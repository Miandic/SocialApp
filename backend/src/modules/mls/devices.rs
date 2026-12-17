use axum::{
    extract::{Path, Query, State},
    routing::{get, post},
    Json, Router,
};
use diffract_mls_wire::{
    roster, Binary, CreateGroup, DeviceWelcome, Group, KeyPackage, PublicDevice, Reservation,
    MAX_KEY_PACKAGE_BYTES, MAX_ROSTER_BYTES, PACKAGE_BATCH, WELCOME_PAGE,
};
use sqlx::{types::Json as DbJson, PgPool};
use uuid::Uuid;

use super::{bounded, conflict, get_directory, invalid, lock_directory, EventRow, GroupPage};
use crate::{
    errors::{AppError, AppResult},
    middleware::auth::AuthUser,
    state::AppState,
};

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/devices", post(publish))
        .route("/accounts/{account}/additional-device", get(lookup))
        .route(
            "/devices/{device}/packages",
            get(package_count).post(upload_packages),
        )
        .route("/devices/{device}/packages/reserve", post(reserve))
        .route("/devices/{device}/welcomes", get(welcomes))
}

async fn publication(pool: &PgPool, account: Uuid) -> AppResult<Option<PublicDevice>> {
    let value = sqlx::query_scalar::<_, DbJson<PublicDevice>>(
        "SELECT publication FROM mls_additional_devices WHERE account_id = $1",
    )
    .bind(account)
    .fetch_optional(pool)
    .await?;
    Ok(value.map(|DbJson(device)| device))
}

async fn lookup(
    State(state): State<AppState>,
    _auth: AuthUser,
    Path(account): Path<Uuid>,
) -> AppResult<Json<Option<PublicDevice>>> {
    Ok(Json(publication(&state.db, account).await?))
}

async fn publish(
    State(state): State<AppState>,
    auth: AuthUser,
    Json(offered): Json<PublicDevice>,
) -> AppResult<Json<PublicDevice>> {
    if !bounded(&offered.proof, MAX_ROSTER_BYTES) {
        return Err(invalid("Invalid signed device roster"));
    }
    let primary = get_directory(&state.db, auth.user_id).await?;
    roster::additional(&primary, &offered).map_err(|_| invalid("Invalid signed device roster"))?;
    sqlx::query("INSERT INTO mls_additional_devices VALUES ($1, $2, $3) ON CONFLICT DO NOTHING")
        .bind(auth.user_id)
        .bind(offered.device)
        .bind(DbJson(&offered))
        .execute(&state.db)
        .await?;
    if publication(&state.db, auth.user_id).await?.as_ref() != Some(&offered) {
        return Err(conflict(
            "A different signed revision already exists for this account",
        ));
    }
    Ok(Json(offered))
}

async fn require_device(pool: &PgPool, account: Uuid, device: Uuid) -> AppResult<()> {
    let exists: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM mls_additional_devices WHERE account_id = $1 AND device_id = $2)",
    ).bind(account).bind(device).fetch_one(pool).await?;
    if !exists {
        return Err(AppError::Forbidden);
    }
    Ok(())
}

async fn package_count(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(device): Path<Uuid>,
) -> AppResult<Json<i64>> {
    require_device(&state.db, auth.user_id, device).await?;
    let count = sqlx::query_scalar("SELECT COUNT(*) FROM mls_device_packages WHERE device_id = $1 AND reservation IS NULL AND expires_at > NOW()")
        .bind(device).fetch_one(&state.db).await?;
    Ok(Json(count))
}

async fn upload_packages(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(device): Path<Uuid>,
    Json(packages): Json<Vec<KeyPackage>>,
) -> AppResult<Json<()>> {
    if packages.is_empty()
        || packages.len() > PACKAGE_BATCH
        || packages
            .iter()
            .any(|key| key.reference.0.len() != 32 || !bounded(&key.message, MAX_KEY_PACKAGE_BYTES))
    {
        return Err(invalid("Invalid device packages"));
    }
    require_device(&state.db, auth.user_id, device).await?;
    let mut tx = state.db.begin().await?;
    lock_directory(&mut tx, auth.user_id).await?;
    let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM mls_device_packages WHERE device_id = $1 AND reservation IS NULL AND expires_at > NOW()")
        .bind(device).fetch_one(&mut *tx).await?;
    if count > 2 * PACKAGE_BATCH as i64 {
        return Err(conflict("Too many available device packages"));
    }
    for package in packages {
        sqlx::query("INSERT INTO mls_device_packages (device_id, reference, message) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING")
            .bind(device).bind(package.reference.0).bind(package.message.0).execute(&mut *tx).await?;
    }
    tx.commit().await?;
    Ok(Json(()))
}

async fn reserve(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(device): Path<Uuid>,
    Json(request): Json<Reservation>,
) -> AppResult<Json<Option<KeyPackage>>> {
    if request.request.is_nil() {
        return Err(invalid("Invalid device package reservation"));
    }
    require_device(&state.db, auth.user_id, device).await?;
    let mut tx = state.db.begin().await?;
    lock_directory(&mut tx, auth.user_id).await?;
    let reserved = sqlx::query_as::<_, (Vec<u8>, Vec<u8>, bool)>("SELECT reference, message, expires_at > NOW() OR group_id IS NOT NULL FROM mls_device_packages WHERE device_id = $1 AND reservation = $2")
        .bind(device).bind(request.request).fetch_optional(&mut *tx).await?;
    let package = if let Some((reference, message, valid)) = reserved {
        valid.then_some((reference, message))
    } else {
        sqlx::query_as("UPDATE mls_device_packages SET reservation = $2 WHERE device_id = $1 AND reference = (
            SELECT reference FROM mls_device_packages WHERE device_id = $1 AND reservation IS NULL AND expires_at > NOW()
            ORDER BY expires_at, reference LIMIT 1) RETURNING reference, message")
            .bind(device).bind(request.request).fetch_optional(&mut *tx).await?
    };
    tx.commit().await?;
    Ok(Json(package.map(|(reference, message)| KeyPackage {
        reference: Binary(reference),
        message: Binary(message),
    })))
}

async fn welcomes(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(device): Path<Uuid>,
    Query(page): Query<GroupPage>,
) -> AppResult<Json<Vec<DeviceWelcome>>> {
    require_device(&state.db, auth.user_id, device).await?;
    #[derive(sqlx::FromRow)]
    struct WelcomeRow {
        creator_id: Uuid,
        creation: DbJson<CreateGroup>,
        #[sqlx(flatten)]
        event: EventRow,
    }
    let rows = sqlx::query_as::<_, WelcomeRow>(
        "SELECT g.creator_id, g.creation, e.* FROM mls_events e
        INNER JOIN mls_groups g ON g.id = e.group_id
        WHERE e.target_device = $1 AND e.sender_id = $2 AND ($3::uuid IS NULL OR g.id > $3)
        ORDER BY g.id LIMIT $4",
    )
    .bind(device)
    .bind(auth.user_id)
    .bind(page.after)
    .bind(WELCOME_PAGE as i64)
    .fetch_all(&state.db)
    .await?;
    Ok(Json(
        rows.into_iter()
            .map(|row| DeviceWelcome {
                group: Group {
                    creator: row.creator_id,
                    creation: row.creation.0,
                },
                event: row.event.into_event(),
            })
            .collect(),
    ))
}
