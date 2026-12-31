mod events;
mod session;
mod storage;
#[cfg(test)]
mod tests;

use crate::{
    errors::{AppError, AppResult},
    middleware::auth::AuthUser,
    state::AppState,
};
use axum::{
    extract::{DefaultBodyLimit, Path, State},
    routing::post,
    Json, Router,
};
use serde::Deserialize;
use serde_json::{json, Value};
use session::{Overflow, Patch, Rights, Session};
use sqlx::{types::Json as DbJson, PgConnection};
use uuid::Uuid;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/{kind}/{id}", post(handle))
        .layer(DefaultBodyLimit::max(400 * 1024))
}

#[derive(Deserialize)]
struct Request {
    path: Vec<String>,
    #[serde(flatten)]
    op: Op,
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all_fields = "camelCase")]
enum Op {
    #[serde(rename = "personal.get")]
    PersonalGet {
        key: String,
        if_version: Option<i64>,
    },
    #[serde(rename = "personal.set")]
    PersonalSet {
        key: String,
        value: Value,
        version: Option<i64>,
    },
    #[serde(rename = "personal.delete")]
    PersonalDelete { key: String, version: Option<i64> },
    #[serde(rename = "shared.get")]
    SharedGet {
        key: String,
        if_version: Option<i64>,
    },
    #[serde(rename = "shared.set")]
    SharedSet {
        key: String,
        value: Value,
        version: Option<i64>,
    },
    #[serde(rename = "shared.delete")]
    SharedDelete { key: String, version: Option<i64> },
    #[serde(rename = "events.append")]
    Append { value: Value, action_id: Uuid },
    #[serde(rename = "events.read")]
    Read { after: i64 },
    #[serde(rename = "events.compact")]
    Compact { through: i64, value: Value },
    #[serde(rename = "session.get")]
    SessionGet,
    #[serde(rename = "session.join")]
    Join,
    #[serde(rename = "session.leave")]
    Leave,
    #[serde(rename = "session.configure")]
    Configure { rules: Patch },
    #[serde(rename = "session.setPermissions")]
    SetPermissions { user_id: Uuid, rights: Rights },
    #[serde(rename = "session.transferHost")]
    TransferHost { user_id: Uuid },
    #[serde(rename = "session.end")]
    End,
    #[serde(rename = "session.heartbeat")]
    Heartbeat,
}

fn invalid(message: &str) -> AppError {
    AppError::BadRequest(message.into())
}
fn quota() -> AppError {
    AppError::QuotaExceeded
}
fn name(value: &str, max: usize) -> bool {
    !value.is_empty() && value.len() <= max && !value.contains('\0')
}

impl Request {
    fn validate(&self) -> AppResult<()> {
        if self.path.len() > 8 || !self.path.iter().all(|s| name(s, 64)) {
            return Err(invalid("Invalid path"));
        }
        use Op::*;
        match &self.op {
            PersonalGet { key, .. }
            | PersonalSet { key, .. }
            | PersonalDelete { key, .. }
            | SharedGet { key, .. }
            | SharedSet { key, .. }
            | SharedDelete { key, .. }
                if !name(key, 128) =>
            {
                Err(invalid("Invalid key"))
            }
            Read { after } if *after < 0 => Err(invalid("Invalid cursor")),
            _ => Ok(()),
        }
    }

    async fn charge(&self, state: &AppState, user: Uuid, kind: &str, id: Uuid) -> AppResult<()> {
        use Op::*;
        let (bucket, limit) = match self.op {
            Append { .. } => ("event", 20),
            PersonalSet { .. }
            | PersonalDelete { .. }
            | SharedSet { .. }
            | SharedDelete { .. }
            | Compact { .. } => ("write", 5),
            Read { .. } | PersonalGet { .. } | SharedGet { .. } | SessionGet => ("read", 32),
            _ => ("session", 10),
        };
        // One rolling second per account, both across a document and on a single insertion.
        let doc = format!("plugins:{user}:{kind}:{id}:{bucket}");
        let allowed: bool = redis::Script::new(
            r#"
            local time = redis.call('TIME')
            local now = time[1] * 1000000 + time[2]
            for i, key in ipairs(KEYS) do
                redis.call('ZREMRANGEBYSCORE', key, '-inf', now - 1000000)
                if redis.call('ZCARD', key) >= tonumber(ARGV[i]) then return 0 end
            end
            for _, key in ipairs(KEYS) do
                redis.call('ZADD', key, now, ARGV[3])
                redis.call('EXPIRE', key, 2)
            end
            return 1
        "#,
        )
        .key(&doc)
        .key(format!("{doc}:{:?}", self.path))
        .arg(limit * 4)
        .arg(limit)
        .arg(Uuid::new_v4().to_string())
        .invoke_async(&mut state.redis.clone())
        .await
        .map_err(anyhow::Error::from)?;
        if !allowed {
            return Err(AppError::RateLimited);
        }
        Ok(())
    }
}

async fn handle(
    State(state): State<AppState>,
    user: AuthUser,
    Path((kind, id)): Path<(String, Uuid)>,
    Json(req): Json<Request>,
) -> AppResult<Json<Value>> {
    req.validate()?;
    if !matches!(kind.as_str(), "post" | "message") {
        return Err(invalid("Unknown document kind"));
    }
    req.charge(&state, user.user_id, &kind, id).await?;
    let mut tx = state.db.begin().await?;
    let result = execute(&mut tx, &kind, id, user.user_id, req).await?;
    tx.commit().await?;
    Ok(Json(result))
}

struct Scope {
    instance: i64,
    user: Uuid,
    encrypted: bool,
    post: Option<Uuid>,
    message: Option<Uuid>,
}

async fn execute(
    db: &mut PgConnection,
    kind: &str,
    id: Uuid,
    user: Uuid,
    req: Request,
) -> AppResult<Value> {
    // Serialize the short transaction across all paths so aggregate checks, role changes
    // and version comparisons see every preceding commit, even on another server.
    sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))")
        .bind(format!("plugin:{kind}:{id}"))
        .execute(&mut *db)
        .await?;
    let post = (kind == "post").then_some(id);
    let message = (kind == "message").then_some(id);
    let (author, encrypted) = if post.is_some() {
        sqlx::query_as::<_, (Uuid, bool)>(
            "SELECT author_id,false FROM posts WHERE id=$1 AND document IS NOT NULL FOR KEY SHARE",
        )
        .bind(id)
        .fetch_optional(&mut *db)
        .await?
    } else {
        sqlx::query_as(
            "SELECT m.sender_id,m.encrypted_content='e2ee' FROM messages m
            JOIN chat_members c ON c.chat_id=m.chat_id AND c.user_id=$2
            WHERE m.id=$1 AND m.message_type='interactive' AND (m.encrypted_content<>'e2ee' OR EXISTS (
                SELECT 1 FROM message_device_ciphertexts x JOIN user_devices d ON d.id=x.device_id
                WHERE x.message_id=m.id AND d.user_id=$2 AND d.is_verified))
            FOR KEY SHARE OF m,c",
        )
        .bind(id)
        .bind(user)
        .fetch_optional(&mut *db)
        .await?
    }
    .ok_or_else(|| AppError::NotFound("Document".into()))?;
    let existing = sqlx::query_as::<_, (i64, DbJson<Session>)>(
        "SELECT id, session FROM plugin_instances WHERE (post_id=$1 OR message_id=$2) AND path=$3",
    )
    .bind(post)
    .bind(message)
    .bind(&req.path)
    .fetch_optional(&mut *db)
    .await?;
    use Op::*;
    let (instance, mut session) = match existing {
        Some((instance, DbJson(session))) => (instance, session),
        None => {
            let session = Session::new(author);
            // Viewing an untouched document creates no server-side state.
            match req.op {
                SessionGet => return Ok(session.view()),
                Leave if user != author => return Ok(session.view()),
                Read { .. } => {
                    return Ok(
                        json!({"events":[],"hasMore":false,"snapshot":null,"droppedThrough":0}),
                    )
                }
                PersonalGet { if_version, .. } | SharedGet { if_version, .. } => {
                    return Ok(storage::empty(if_version))
                }
                PersonalDelete { version, .. } | SharedDelete { version, .. } => {
                    if matches!(req.op, SharedDelete { .. }) {
                        session.permit(user, false)?
                    }
                    if version.is_some_and(|v| v != 0) {
                        return Err(AppError::Conflict("Stale version".into()));
                    }
                    return Ok(json!({"version":0}));
                }
                _ => (),
            }
            let instance = sqlx::query_scalar(
                "INSERT INTO plugin_instances(post_id, message_id, path, session, created_by)
                 SELECT $1, $2, $3, $4, $5
                 WHERE (SELECT count(*) FROM plugin_instances
                        WHERE (post_id=$1 OR message_id=$2) AND created_by=$5) < 64
                 RETURNING id",
            )
            .bind(post)
            .bind(message)
            .bind(&req.path)
            .bind(DbJson(&session))
            .bind(user)
            .fetch_optional(&mut *db)
            .await?
            .ok_or_else(quota)?;
            (instance, session)
        }
    };
    let scope = Scope {
        instance,
        user,
        encrypted,
        post,
        message,
    };
    let mut changed = session.expire(chrono::Utc::now().timestamp());
    let result = match req.op {
        SessionGet => session.view(),
        PersonalGet { key, if_version } => scope.get(db, Some(user), &key, if_version).await?,
        SharedGet { key, if_version } => scope.get(db, None, &key, if_version).await?,
        PersonalSet {
            key,
            value,
            version,
        } => {
            scope
                .write(db, Some(user), &key, Some(value), version)
                .await?
        }
        PersonalDelete { key, version } => scope.write(db, Some(user), &key, None, version).await?,
        SharedSet {
            key,
            value,
            version,
        } => {
            session.permit(user, false)?;
            scope.write(db, None, &key, Some(value), version).await?
        }
        SharedDelete { key, version } => {
            session.permit(user, false)?;
            scope.write(db, None, &key, None, version).await?
        }
        Append { value, action_id } => {
            session.permit(user, true)?;
            scope
                .append(db, value, action_id, session.overflow())
                .await?
        }
        Read { after } => scope.read(db, after).await?,
        Compact { through, value } => {
            session.require_host(user)?;
            scope.compact(db, through, value).await?
        }
        op => {
            session.apply(user, &op)?;
            changed = true;
            session.view()
        }
    };
    if changed {
        sqlx::query("UPDATE plugin_instances SET session=$2 WHERE id=$1")
            .bind(instance)
            .bind(DbJson(session))
            .execute(db)
            .await?;
    }
    Ok(result)
}
