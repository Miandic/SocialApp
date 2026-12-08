use axum::{
    extract::{DefaultBodyLimit, Path, State},
    http::header,
    response::IntoResponse,
    routing::{get, put},
    Json, Router,
};
use diffract_mls_wire::{Binary, PairingMailbox, MAX_PAIRING_PACKET, PAIRING_TTL_SECONDS};
use serde::Deserialize;
use uuid::Uuid;

use crate::{
    errors::{AppError, AppResult},
    middleware::auth::AuthUser,
    state::AppState,
};

use super::{bounded, conflict, invalid, lock_directory};

const MAX_ACTIVE: i64 = 8;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/{session}", get(read).post(start))
        .route("/{session}/{step}", put(write))
        .layer(DefaultBodyLimit::max(8 * 1024))
}

async fn start(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(session): Path<Uuid>,
) -> AppResult<Json<()>> {
    if session.is_nil() {
        return Err(invalid("Invalid device pairing session"));
    }
    let mut tx = state.db.begin().await?;
    lock_directory(&mut tx, auth.user_id).await?;
    sqlx::query("DELETE FROM mls_device_pairings WHERE account_id = $1 AND expires_at <= NOW()")
        .bind(auth.user_id)
        .execute(&mut *tx)
        .await?;
    let active = sqlx::query_scalar::<_, i64>(
        "SELECT COUNT(*) FROM mls_device_pairings WHERE account_id = $1 AND session_id <> $2",
    )
    .bind(auth.user_id)
    .bind(session)
    .fetch_one(&mut *tx)
    .await?;
    if active >= MAX_ACTIVE {
        return Err(conflict("Too many active pairing sessions"));
    }
    sqlx::query(
        "INSERT INTO mls_device_pairings (account_id, session_id, expires_at)
         VALUES ($1, $2, NOW() + $3 * INTERVAL '1 second') ON CONFLICT DO NOTHING",
    )
    .bind(auth.user_id)
    .bind(session)
    .bind(PAIRING_TTL_SECONDS as f64)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(()))
}

async fn read(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(session): Path<Uuid>,
) -> AppResult<impl IntoResponse> {
    let (request, approval) = sqlx::query_as::<_, (Option<Vec<u8>>, Option<Vec<u8>>)>(
        "SELECT request, approval FROM mls_device_pairings
         WHERE account_id = $1 AND session_id = $2 AND expires_at > NOW()",
    )
    .bind(auth.user_id)
    .bind(session)
    .fetch_optional(&state.db)
    .await?
    .ok_or_else(|| AppError::NotFound("No active device pairing session".into()))?;
    Ok((
        [(header::CACHE_CONTROL, "no-store")],
        Json(PairingMailbox {
            request: request.map(Binary),
            approval: approval.map(Binary),
        }),
    ))
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum Step {
    Request,
    Approval,
}

async fn write(
    State(state): State<AppState>,
    auth: AuthUser,
    Path((session, step)): Path<(Uuid, Step)>,
    Json(packet): Json<Binary>,
) -> AppResult<Json<()>> {
    if !bounded(&packet, MAX_PAIRING_PACKET) {
        return Err(invalid("Invalid device pairing packet length"));
    }
    let statement = match step {
        Step::Request => {
            "UPDATE mls_device_pairings SET request = $3
             WHERE account_id = $1 AND session_id = $2 AND expires_at > NOW()
               AND (request IS NULL OR request = $3)"
        }
        Step::Approval => {
            "UPDATE mls_device_pairings SET approval = $3
             WHERE account_id = $1 AND session_id = $2 AND expires_at > NOW()
               AND request IS NOT NULL AND (approval IS NULL OR approval = $3)"
        }
    };
    if sqlx::query(statement)
        .bind(auth.user_id)
        .bind(session)
        .bind(packet.0)
        .execute(&state.db)
        .await?
        .rows_affected()
        != 1
    {
        return Err(conflict(
            "Device pairing session is unavailable for this packet",
        ));
    }
    Ok(Json(()))
}
