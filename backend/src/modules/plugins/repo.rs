use sqlx::{types::Json, PgPool};
use uuid::Uuid;

use super::models::{Detail, Likes, Mark, Overview, Plugin, PluginCard, SavePlugin, Source};
use crate::errors::{AppError, AppResult};
use crate::modules::media::links;

fn missing() -> AppError {
    AppError::NotFound("Плагин или версия недоступны".into())
}

const SUMMARY: &str = "
    p.id, p.author_id, u.username, p.revision,
    COALESCE(CASE WHEN p.author_id = $1 THEN p.draft->>'name' END, p.name) AS name,
    COALESCE(CASE WHEN p.author_id = $1 THEN p.draft->>'description' END, p.description) AS description,
    COALESCE(CASE WHEN p.author_id = $1 THEN p.draft->>'cover' END, p.cover) AS cover,
    p.deleted_at IS NOT NULL AS deleted,
    p.author_id = $1 AND p.draft IS NOT NULL AS has_draft,
    l.version_id, v.version, v.kind, COALESCE(v.uniforms, '[]'::jsonb) AS uniforms,
    COALESCE(l.is_favorite, false) AS is_favorite, l.last_used_at,
    COALESCE(supports_quick_input(v), false) AS supports_quick_input,
    COALESCE(l.version_id = (SELECT quick_input_version($1)), false) AS is_default";

const JOINS: &str = "
    FROM plugins p JOIN users u ON u.id = p.author_id
    LEFT JOIN plugin_library l ON l.plugin_id = p.id AND l.user_id = $1
    LEFT JOIN plugin_versions v ON v.id = l.version_id";

// Only the pinned version's input schema is needed for file selection.
pub async fn list(db: &PgPool, user: Uuid) -> AppResult<Vec<Plugin>> {
    Ok(sqlx::query_as(&format!(
        "SELECT {SUMMARY} {JOINS}
        LEFT JOIN plugin_starters s ON s.plugin_id = p.id
        WHERE (p.author_id = $1 AND p.deleted_at IS NULL) OR l.user_id IS NOT NULL
        ORDER BY COALESCE(l.added_at, p.created_at) DESC, s.position, p.id"
    ))
    .bind(user)
    .fetch_all(db)
    .await?)
}

const HISTORY: &str = "
    COALESCE((SELECT jsonb_agg(jsonb_build_object(
            'id', r.id, 'version', r.version, 'stable', r.stable, 'created_at', r.created_at
        ) ORDER BY r.version DESC)
        FROM plugin_versions r WHERE r.plugin_id = p.id
            AND (p.deleted_at IS NULL OR l.version_id = r.id)), '[]') AS versions";

const CARD: &str = "
    p.id, u.username, p.name, p.description, p.cover, latest.version, latest.kind,
    (SELECT count(*) FROM plugin_likes WHERE plugin_id = p.id) AS like_count,
    EXISTS(SELECT 1 FROM plugin_likes WHERE plugin_id = p.id AND user_id = $1) AS is_liked";

const RELEASES: &str = "
    FROM plugins p JOIN users u ON u.id = p.author_id
    JOIN LATERAL (
        SELECT v.version, v.kind, v.created_at FROM plugin_versions v
        WHERE v.plugin_id = p.id ORDER BY v.version DESC LIMIT 1
    ) latest ON true";

pub async fn by_author(db: &PgPool, user: Uuid, username: &str) -> AppResult<Vec<PluginCard>> {
    Ok(sqlx::query_as(&format!(
        "SELECT {CARD} {RELEASES}
         WHERE u.username = $2 AND p.deleted_at IS NULL
         ORDER BY latest.created_at DESC, p.id"
    ))
    .bind(user)
    .bind(username)
    .fetch_all(db)
    .await?)
}

pub async fn search(
    db: &PgPool,
    viewer: Uuid,
    term: &str,
    handles_only: bool,
    offset: i64,
    limit: i64,
) -> AppResult<Vec<PluginCard>> {
    Ok(sqlx::query_as(&format!(
        "SELECT {CARD} {RELEASES}
         WHERE p.deleted_at IS NULL AND (
            strpos(lower(u.username), lower($2)) > 0
            OR (NOT $3 AND (strpos(lower(p.name), lower($2)) > 0
                       OR strpos(lower(p.description), lower($2)) > 0)))
         ORDER BY CASE
            WHEN NOT $3 AND lower(p.name) = lower($2) THEN 0
            WHEN NOT $3 AND starts_with(lower(p.name), lower($2)) THEN 1
            WHEN NOT $3 AND strpos(lower(p.name), lower($2)) > 0 THEN 2
            WHEN lower(u.username) = lower($2) THEN 3
            WHEN starts_with(lower(u.username), lower($2)) THEN 4
            ELSE 5 END, latest.created_at DESC, p.id
         LIMIT $5 OFFSET $4"
    ))
    .bind(viewer)
    .bind(term)
    .bind(handles_only)
    .bind(offset)
    .bind(limit)
    .fetch_all(db)
    .await?)
}

pub async fn overview(db: &PgPool, user: Uuid, id: Uuid) -> AppResult<Overview> {
    sqlx::query_as(&format!(
        "SELECT {CARD}, {HISTORY}, l.version_id AS pinned_version_id {RELEASES}
         LEFT JOIN plugin_library l ON l.plugin_id = p.id AND l.user_id = $1
         WHERE p.id = $2 AND p.deleted_at IS NULL"
    ))
    .bind(user)
    .bind(id)
    .fetch_optional(db)
    .await?
    .ok_or_else(missing)
}

pub async fn set_liked(db: &PgPool, user: Uuid, id: Uuid, liked: bool) -> AppResult<Likes> {
    let mut tx = db.begin().await?;
    // Serialize writes with deletion and other likes before reading the new total.
    sqlx::query(
        "SELECT id FROM plugins WHERE id = $1 AND deleted_at IS NULL
         AND EXISTS (SELECT 1 FROM plugin_versions WHERE plugin_id = $1)
         FOR NO KEY UPDATE",
    )
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(missing)?;
    let change = if liked {
        "INSERT INTO plugin_likes (plugin_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING"
    } else {
        "DELETE FROM plugin_likes WHERE plugin_id = $1 AND user_id = $2"
    };
    sqlx::query(change)
        .bind(id)
        .bind(user)
        .execute(&mut *tx)
        .await?;
    let like_count = sqlx::query_scalar("SELECT count(*) FROM plugin_likes WHERE plugin_id = $1")
        .bind(id)
        .fetch_one(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(Likes {
        like_count,
        is_liked: liked,
    })
}

// Deleted plugins remain readable only through a pre-existing pin.
pub async fn detail(db: &PgPool, user: Uuid, id: Uuid) -> AppResult<Detail> {
    sqlx::query_as(&format!(
        "SELECT {SUMMARY}, {HISTORY},
        CASE WHEN p.author_id = $1 THEN p.draft->'source' END AS draft
        {JOINS} WHERE p.id = $2 AND (l.user_id IS NOT NULL OR (p.deleted_at IS NULL AND
            (p.author_id = $1 OR EXISTS (SELECT 1 FROM plugin_versions WHERE plugin_id = p.id))))"
    ))
    .bind(user)
    .bind(id)
    .fetch_optional(db)
    .await?
    .ok_or_else(missing)
}

pub async fn source(db: &PgPool, user: Uuid, id: Uuid, version: Uuid) -> AppResult<Source> {
    sqlx::query_as(
        "SELECT v.kind, v.html, v.css, v.js, v.uniforms, v.resources
        FROM plugin_versions v JOIN plugins p ON p.id = v.plugin_id
        WHERE p.id = $2 AND v.id = $3 AND (
            p.deleted_at IS NULL
            OR EXISTS (SELECT 1 FROM plugin_library WHERE user_id = $1 AND version_id = v.id))",
    )
    .bind(user)
    .bind(id)
    .bind(version)
    .fetch_optional(db)
    .await?
    .ok_or_else(missing)
}

pub async fn save(db: &PgPool, user: Uuid, id: Option<Uuid>, req: SavePlugin) -> AppResult<Uuid> {
    req.validate()?;
    let media = links::plugin(&req.source.resources)?;
    let mut tx = db.begin().await?;
    // Keep unreleased metadata out of other users' libraries too.
    let draft = (!req.release).then(|| serde_json::json!({
        "name": req.name.trim(), "description": req.description, "cover": req.cover, "source": req.source
    }));
    let id = if let Some(id) = id {
        let revision: i32 = sqlx::query_scalar(
            "SELECT revision FROM plugins
            WHERE id = $1 AND author_id = $2 AND deleted_at IS NULL FOR UPDATE",
        )
        .bind(id)
        .bind(user)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(missing)?;
        if Some(revision) != req.revision {
            return Err(AppError::Conflict(
                "Плагин изменён на другом устройстве. Откройте его заново.".into(),
            ));
        }
        sqlx::query(
            "UPDATE plugins SET
            name = CASE WHEN $5::jsonb IS NULL THEN $2 ELSE name END,
            description = CASE WHEN $5 IS NULL THEN $3 ELSE description END,
            cover = CASE WHEN $5 IS NULL THEN $4 ELSE cover END,
            draft = $5,
            revision = revision + 1, updated_at = now() WHERE id = $1",
        )
        .bind(id)
        .bind(req.name.trim())
        .bind(&req.description)
        .bind(&req.cover)
        .bind(draft)
        .execute(&mut *tx)
        .await?;
        id
    } else {
        let created = sqlx::query_scalar("INSERT INTO plugins (author_id, name, description, cover, draft, import_id)
            VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (author_id, import_id) DO NOTHING RETURNING id")
            .bind(user).bind(req.name.trim()).bind(&req.description).bind(&req.cover).bind(draft)
            .bind(req.import_id).fetch_optional(&mut *tx).await?;
        match created {
            Some(id) => id,
            None => {
                // A browser may retry after the first response was lost.
                return sqlx::query_scalar("SELECT p.id FROM plugins p JOIN plugin_versions v ON p.id = v.plugin_id
                    WHERE p.author_id = $1 AND p.import_id = $2 AND p.deleted_at IS NULL AND v.version = 1
                    AND (v.kind, v.html, v.css, v.js) = ($3, $4, $5, $6)")
                    .bind(user).bind(req.import_id).bind(&req.source.kind).bind(&req.source.html)
                    .bind(&req.source.css).bind(&req.source.js).fetch_optional(&mut *tx).await?
                    .ok_or_else(|| AppError::Conflict("Этот шаблон уже переносился и был изменён или удалён".into()));
            }
        }
    };

    if req.release {
        // The parent row is locked until commit. Two devices cannot issue the same number.
        let s = &req.source;
        let (version_id, number): (Uuid, i32) = sqlx::query_as(
            "INSERT INTO plugin_versions
            (plugin_id, version, stable, kind, html, css, js, uniforms, resources)
            SELECT $1, COALESCE(MAX(version), 0) + 1, $2, $3, $4, $5, $6, $7, $8
            FROM plugin_versions WHERE plugin_id = $1 RETURNING id, version",
        )
        .bind(id)
        .bind(req.stable)
        .bind(&s.kind)
        .bind(&s.html)
        .bind(&s.css)
        .bind(&s.js)
        .bind(Json(&s.uniforms))
        .bind(&s.resources)
        .fetch_one(&mut *tx)
        .await?;
        links::attach(&mut tx, user, links::Owner::Version(version_id), &media).await?;
        // Never move a pin on release, even for the author.
        if number == 1 {
            sqlx::query(
                "INSERT INTO plugin_library (user_id, plugin_id, version_id) VALUES ($1, $2, $3)",
            )
            .bind(user)
            .bind(id)
            .bind(version_id)
            .execute(&mut *tx)
            .await?;
        }
    } else {
        links::attach(&mut tx, user, links::Owner::Draft(id), &media).await?;
    }
    links::prune_draft(&mut tx, id, (!req.release).then_some(&media)).await?;
    tx.commit().await?;
    Ok(id)
}

pub async fn set_stable(
    db: &PgPool,
    user: Uuid,
    id: Uuid,
    version: Uuid,
    stable: bool,
) -> AppResult<()> {
    let result = sqlx::query(
        "UPDATE plugin_versions v SET stable = $4 FROM plugins p
        WHERE p.id = $2 AND p.author_id = $1 AND p.deleted_at IS NULL
            AND v.plugin_id = p.id AND v.id = $3",
    )
    .bind(user)
    .bind(id)
    .bind(version)
    .bind(stable)
    .execute(db)
    .await?;
    changed(result)
}

pub async fn delete(db: &PgPool, user: Uuid, id: Uuid) -> AppResult<()> {
    let mut tx = db.begin().await?;
    changed(
        sqlx::query(
            "UPDATE plugins SET deleted_at = now(), draft = NULL
        WHERE id = $2 AND author_id = $1 AND deleted_at IS NULL",
        )
        .bind(user)
        .bind(id)
        .execute(&mut *tx)
        .await?,
    )?;
    sqlx::query("DELETE FROM plugin_library WHERE user_id = $1 AND plugin_id = $2")
        .bind(user)
        .bind(id)
        .execute(&mut *tx)
        .await?;
    links::prune_draft(&mut tx, id, None).await?;
    sqlx::query("SELECT release_unpinned_media($1)")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(())
}

pub async fn default_source(db: &PgPool, user: Uuid) -> AppResult<Option<Source>> {
    Ok(sqlx::query_as(
        "SELECT v.kind, v.html, v.css, v.js, v.uniforms, v.resources
         FROM plugin_versions v WHERE v.id = quick_input_version($1)",
    )
    .bind(user)
    .fetch_optional(db)
    .await?)
}

pub async fn set_default(db: &PgPool, user: Uuid, version: Option<Uuid>) -> AppResult<()> {
    let mut tx = db.begin().await?;
    // Serialize competing choices even when neither device has a default yet.
    sqlx::query("SELECT id FROM users WHERE id = $1 FOR NO KEY UPDATE")
        .bind(user)
        .execute(&mut *tx)
        .await?;
    sqlx::query("UPDATE plugin_library SET is_default = false WHERE user_id = $1 AND is_default")
        .bind(user)
        .execute(&mut *tx)
        .await?;
    if let Some(version) = version {
        let updated = sqlx::query(
            "UPDATE plugin_library l SET is_default = true FROM plugin_versions v
             WHERE l.user_id = $1 AND l.version_id = $2 AND v.id = l.version_id
               AND supports_quick_input(v)",
        )
        .bind(user)
        .bind(version)
        .execute(&mut *tx)
        .await?;
        if updated.rows_affected() == 0 {
            return Err(AppError::Validation(
                "Выберите версию из библиотеки с одним текстовым полем".into(),
            ));
        }
    }
    tx.commit().await?;
    Ok(())
}

pub async fn select(db: &PgPool, user: Uuid, id: Uuid, version: Uuid) -> AppResult<()> {
    let result = sqlx::query(
        "INSERT INTO plugin_library (user_id, plugin_id, version_id)
        SELECT $1, p.id, v.id FROM plugins p JOIN plugin_versions v ON p.id = v.plugin_id
        WHERE p.id = $2 AND v.id = $3 AND p.deleted_at IS NULL FOR SHARE OF p
        ON CONFLICT (user_id, plugin_id) DO UPDATE SET version_id = EXCLUDED.version_id,
            is_default = plugin_library.is_default AND
                (SELECT supports_quick_input(v) FROM plugin_versions v WHERE v.id = $3)",
    )
    .bind(user)
    .bind(id)
    .bind(version)
    .execute(db)
    .await?;
    changed(result)
}

pub async fn mark(db: &PgPool, user: Uuid, id: Uuid, mark: Mark) -> AppResult<()> {
    let query = match mark {
        Mark::Favorite(value) => sqlx::query(
            "UPDATE plugin_library SET is_favorite = $1
            WHERE user_id = $2 AND plugin_id = $3",
        )
        .bind(value),
        Mark::Used(version) => sqlx::query(
            "UPDATE plugin_library SET last_used_at = now()
            WHERE version_id = $1 AND user_id = $2 AND plugin_id = $3",
        )
        .bind(version),
    };
    changed(query.bind(user).bind(id).execute(db).await?)
}

pub async fn remove(db: &PgPool, user: Uuid, id: Uuid) -> AppResult<()> {
    // Serialize the last two unpins with each other and with soft deletion.
    // The trigger must see committed removals in its library snapshot.
    let mut tx = db.begin().await?;
    sqlx::query("SELECT FROM plugins WHERE id=$1 FOR UPDATE")
        .bind(id)
        .fetch_optional(&mut *tx)
        .await?;
    changed(
        sqlx::query("DELETE FROM plugin_library WHERE user_id = $1 AND plugin_id = $2")
            .bind(user)
            .bind(id)
            .execute(&mut *tx)
            .await?,
    )?;
    tx.commit().await?;
    Ok(())
}

fn changed(result: sqlx::postgres::PgQueryResult) -> AppResult<()> {
    if result.rows_affected() == 0 {
        Err(missing())
    } else {
        Ok(())
    }
}
