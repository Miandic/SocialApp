use aws_sdk_s3::primitives::ByteStream;
use axum::{
    body::Body,
    extract::{Path, Query, State},
    response::IntoResponse,
    Json,
};
use bytes::{Bytes, BytesMut};
use futures::StreamExt;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use sqlx::{PgConnection, PgPool};
use std::time::Duration;
use tokio::sync::Semaphore;
use tokio::time::timeout;
use uuid::Uuid;

use crate::{
    errors::{AppError, AppResult},
    middleware::auth::AuthUser,
    state::AppState,
};

pub const MAX_BYTES: usize = 200 * 1024 * 1024;
static UPLOAD_SLOTS: Semaphore = Semaphore::const_new(2);

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Scope {
    chat_id: Option<Uuid>,
    #[serde(default)]
    preview: bool,
}

#[derive(Serialize)]
pub struct Uploaded {
    id: Uuid,
}

fn bucket(state: &AppState) -> String {
    format!("{}-resources", state.config.s3_bucket)
}

pub async fn start(state: AppState) -> anyhow::Result<()> {
    let name = bucket(&state);
    let s3 = &state.s3_client;
    // Unlike the legacy upload bucket, this bucket never grants public read.
    if s3.head_bucket().bucket(&name).send().await.is_err() {
        s3.create_bucket().bucket(&name).send().await?;
    }
    tokio::spawn(async move {
        let mut timer = tokio::time::interval(Duration::from_secs(30));
        loop {
            timer.tick().await;
            if let Err(e) = cleanup(&state).await {
                tracing::warn!("Failed to clean up media: {e:?}");
            }
        }
    });
    Ok(())
}

pub(super) fn missing() -> AppError {
    AppError::NotFound("Media unavailable".into())
}

pub(super) async fn member(conn: &mut PgConnection, chat: Uuid, user: Uuid) -> AppResult<()> {
    sqlx::query("SELECT FROM chat_members WHERE chat_id = $1 AND user_id = $2 FOR KEY SHARE")
        .bind(chat)
        .bind(user)
        .fetch_optional(conn)
        .await?
        .ok_or_else(missing)?;
    Ok(())
}

async fn lease(conn: &mut PgConnection, id: Uuid, user: Uuid) -> AppResult<Json<Uploaded>> {
    sqlx::query(
        "INSERT INTO media_uploads VALUES ($1,$2,now() + interval '1 hour')
        ON CONFLICT (resource_id,user_id) DO UPDATE SET expires_at = excluded.expires_at",
    )
    .bind(id)
    .bind(user)
    .execute(conn)
    .await?;
    Ok(Json(Uploaded { id }))
}

async fn read_upload(body: Body, limit: usize, idle: Duration) -> AppResult<Bytes> {
    let mut stream = body
        .into_data_stream()
        .filter(|chunk| std::future::ready(!matches!(chunk, Ok(data) if data.is_empty())));
    let mut bytes = BytesMut::new();
    while let Some(chunk) = timeout(idle, stream.next())
        .await
        .map_err(|_| AppError::BadRequest("Upload timed out".into()))?
    {
        let chunk = chunk.map_err(|_| AppError::BadRequest("Invalid upload".into()))?;
        if chunk.len() > limit - bytes.len() {
            return Err(AppError::BadRequest("File exceeds 200 MiB".into()));
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes.freeze())
}

pub async fn upload(
    State(state): State<AppState>,
    user: AuthUser,
    Query(scope): Query<Scope>,
    body: Body,
) -> AppResult<Json<Uploaded>> {
    if let Some(chat) = scope.chat_id {
        member(&mut *state.db.acquire().await?, chat, user.user_id).await?;
    }
    let _slot = timeout(Duration::from_secs(30), UPLOAD_SLOTS.acquire())
        .await
        .map_err(|_| AppError::Conflict("Upload queue busy, try again".into()))?
        .expect("upload semaphore stays open");
    let tag = if scope.chat_id.is_some() { 16 } else { 0 };
    let data = read_upload(body, MAX_BYTES + tag, Duration::from_secs(60)).await?;
    if data.len() < tag {
        return Err(AppError::Validation("Missing authentication tag".into()));
    }
    let hash_data = data.clone();
    let digest = tokio::task::spawn_blocking(move || Sha256::digest(hash_data).to_vec())
        .await
        .map_err(anyhow::Error::from)?;

    let candidate = Uuid::new_v4();
    // Register the object before PUT. If the task dies or commit fails, this
    // job survives. Lock it until commit so the cleaner cannot race a live PUT.
    sqlx::query("INSERT INTO media_deletions VALUES ($1, now() + interval '1 hour')")
        .bind(candidate)
        .execute(&state.db)
        .await?;
    let mut tx = state.db.begin().await?;
    sqlx::query("DELETE FROM media_deletions WHERE id=$1 RETURNING id")
        .bind(candidate)
        .fetch_one(&mut *tx)
        .await?;
    if let Some(chat) = scope.chat_id {
        member(&mut tx, chat, user.user_id).await?;
    }
    let id: Uuid = sqlx::query_scalar(
        "INSERT INTO media_resources(id,chat_id,digest,byte_size)
        VALUES ($1,$2,$3,$4) ON CONFLICT (chat_id,digest) DO UPDATE SET digest = excluded.digest
        RETURNING id",
    )
    .bind(candidate)
    .bind(scope.chat_id)
    .bind(digest)
    .bind(data.len() as i32)
    .fetch_one(&mut *tx)
    .await?;
    if id == candidate {
        state
            .s3_client
            .put_object()
            .bucket(bucket(&state))
            .key(id.to_string())
            .body(ByteStream::from(data))
            .content_type("application/octet-stream")
            .send()
            .await
            .map_err(anyhow::Error::from)?;
    }
    let result = lease(&mut tx, id, user.user_id).await?;
    tx.commit().await?;
    Ok(result)
}

pub async fn reuse(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
    Query(scope): Query<Scope>,
) -> AppResult<Json<Uploaded>> {
    let chat = scope.chat_id.ok_or_else(missing)?;
    let mut tx = state.db.begin().await?;
    member(&mut tx, chat, user.user_id).await?;
    sqlx::query("SELECT FROM media_resources WHERE id=$1 AND chat_id=$2 FOR UPDATE")
        .bind(id)
        .bind(chat)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(missing)?;
    readable(&mut tx, id, user.user_id, Some(chat), true).await?;
    let result = lease(&mut tx, id, user.user_id).await?;
    tx.commit().await?;
    Ok(result)
}

async fn readable(
    conn: &mut PgConnection,
    id: Uuid,
    user: Uuid,
    chat: Option<Uuid>,
    preview: bool,
) -> AppResult<()> {
    sqlx::query("SELECT FROM media_resources WHERE id=$1 AND readable_media(id,$2,$3,$4)")
        .bind(id)
        .bind(user)
        .bind(chat)
        .bind(preview)
        .fetch_optional(conn)
        .await?
        .ok_or_else(missing)?;
    Ok(())
}

pub async fn get(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
    Query(scope): Query<Scope>,
) -> AppResult<impl IntoResponse> {
    readable(
        &mut *state.db.acquire().await?,
        id,
        user.user_id,
        scope.chat_id,
        scope.preview,
    )
    .await?;
    let object = state
        .s3_client
        .get_object()
        .bucket(bucket(&state))
        .key(id.to_string())
        .send()
        .await
        .map_err(|e| {
            if e.as_service_error().is_some_and(|s| s.is_no_such_key()) {
                missing()
            } else {
                AppError::Internal(e.into())
            }
        })?;
    let length = object
        .content_length()
        .filter(|n| *n >= 0)
        .ok_or_else(|| anyhow::anyhow!("S3 response missing object length"))?
        .to_string();
    let stream = futures::stream::unfold(object.body, |mut body| async move {
        body.next().await.map(|chunk| (chunk, body))
    });
    Ok((
        [
            ("content-length", length.as_str()),
            ("content-type", "application/octet-stream"),
            ("x-content-type-options", "nosniff"),
            ("content-disposition", "attachment"),
            ("cache-control", "private, no-store"),
        ],
        Body::from_stream(stream),
    )
        .into_response())
}

async fn expire(db: &PgPool) -> AppResult<()> {
    let mut tx = db.begin().await?;
    let ids: Vec<Uuid> = sqlx::query_scalar(
        "SELECT id FROM media_resources r
        WHERE (ref_count=0 AND NOT EXISTS (SELECT FROM media_uploads WHERE resource_id=r.id))
           OR EXISTS (SELECT FROM media_uploads WHERE resource_id=r.id AND expires_at <= now())
        ORDER BY id LIMIT 256 FOR UPDATE SKIP LOCKED",
    )
    .fetch_all(&mut *tx)
    .await?;
    sqlx::query("DELETE FROM media_uploads WHERE resource_id=ANY($1) AND expires_at <= now()")
        .bind(&ids)
        .execute(&mut *tx)
        .await?;
    sqlx::query(
        "DELETE FROM media_resources r WHERE id=ANY($1) AND ref_count=0
        AND NOT EXISTS (SELECT FROM media_uploads WHERE resource_id=r.id)",
    )
    .bind(&ids)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(())
}

async fn cleanup(state: &AppState) -> AppResult<()> {
    expire(&state.db).await?;
    let jobs: Vec<Uuid> = sqlx::query_scalar(
        "UPDATE media_deletions SET due_at=now()+interval '5 minutes'
        WHERE id IN (SELECT id FROM media_deletions WHERE due_at<=now() ORDER BY due_at
            LIMIT 128 FOR UPDATE SKIP LOCKED) RETURNING id",
    )
    .fetch_all(&state.db)
    .await?;
    for id in jobs {
        match state
            .s3_client
            .delete_object()
            .bucket(bucket(state))
            .key(id.to_string())
            .send()
            .await
        {
            Ok(_) => {
                sqlx::query("DELETE FROM media_deletions WHERE id=$1")
                    .bind(id)
                    .execute(&state.db)
                    .await?;
            }
            Err(e) => tracing::warn!("Failed to remove media {id}: {e}"),
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use futures::stream;
    use std::io;

    #[tokio::test]
    async fn upload_limits_apply_across_chunks_and_idle_reads() {
        let idle = Duration::from_secs(1);
        let chunks = || {
            Body::from_stream(stream::iter([
                Ok::<_, io::Error>(Bytes::from_static(b"ab")),
                Ok(Bytes::from_static(b"c")),
            ]))
        };
        assert!(read_upload(Body::empty(), 0, idle)
            .await
            .unwrap()
            .is_empty());
        assert_eq!(read_upload(chunks(), 3, idle).await.unwrap(), "abc");
        assert!(read_upload(chunks(), 2, idle).await.is_err());
        let stalled = Body::from_stream(stream::pending::<io::Result<Bytes>>());
        assert!(
            matches!(read_upload(stalled, 3, Duration::from_millis(5)).await,
            Err(AppError::BadRequest(reason)) if reason == "Upload timed out")
        );
    }
}
