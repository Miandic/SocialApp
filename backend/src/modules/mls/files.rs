use aws_sdk_s3::primitives::ByteStream;
use axum::{
    body::Bytes,
    extract::{Path, State},
    http::{header, StatusCode},
    response::IntoResponse,
};
use diffract_mls_wire::MAX_FILE_CIPHERTEXT_BYTES;
use sha2::{Digest, Sha256};
use sqlx::PgPool;
use uuid::Uuid;

use super::{conflict, invalid};
use crate::{
    errors::{AppError, AppResult},
    middleware::auth::AuthUser,
    state::AppState,
};

pub async fn upload(
    State(state): State<AppState>,
    auth: AuthUser,
    Path((group, object)): Path<(Uuid, Uuid)>,
    ciphertext: Bytes,
) -> AppResult<StatusCode> {
    if object.is_nil() || ciphertext.is_empty() || ciphertext.len() > MAX_FILE_CIPHERTEXT_BYTES {
        return Err(invalid("Invalid MLS object size or identifier"));
    }
    member(&state.db, auth.user_id, group).await?;
    let bucket = private_bucket(&state);
    let digest = Sha256::digest(&ciphertext);
    let mut tx = state.db.begin().await?;
    let inserted =
        sqlx::query("INSERT INTO mls_objects VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING")
            .bind(group)
            .bind(object)
            .bind(auth.user_id)
            .bind(digest.as_slice())
            .bind(ciphertext.len() as i32)
            .execute(&mut *tx)
            .await?
            .rows_affected();
    if inserted == 0 {
        let previous = sqlx::query_as::<_, (Uuid, Vec<u8>)>(
            "SELECT owner_id, digest FROM mls_objects WHERE group_id = $1 AND object_id = $2",
        )
        .bind(group)
        .bind(object)
        .fetch_one(&mut *tx)
        .await?;
        if previous.0 != auth.user_id || previous.1 != digest.as_slice() {
            return Err(conflict(
                "MLS object identifier already has different bytes",
            ));
        }
    } else {
        ensure_bucket(&state, &bucket).await?;
        state
            .s3_client
            .put_object()
            .bucket(bucket)
            .key(key(group, object))
            .content_type("application/octet-stream")
            .body(ByteStream::from(ciphertext))
            .send()
            .await
            .map_err(|error| AppError::Internal(anyhow::anyhow!("Write MLS object: {error}")))?;
    }
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

pub async fn download(
    State(state): State<AppState>,
    auth: AuthUser,
    Path((group, object)): Path<(Uuid, Uuid)>,
) -> AppResult<impl IntoResponse> {
    member(&state.db, auth.user_id, group).await?;
    let (size, digest) = sqlx::query_as::<_, (i32, Vec<u8>)>(
        "SELECT byte_count, digest FROM mls_objects WHERE group_id = $1 AND object_id = $2",
    )
    .bind(group)
    .bind(object)
    .fetch_optional(&state.db)
    .await?
    .ok_or_else(|| AppError::NotFound("MLS object not found".into()))?;
    let response = state
        .s3_client
        .get_object()
        .bucket(private_bucket(&state))
        .key(key(group, object))
        .send()
        .await
        .map_err(|error| AppError::Internal(anyhow::anyhow!("Read MLS object: {error}")))?;
    if response.content_length() != Some(i64::from(size)) {
        return Err(AppError::Internal(anyhow::anyhow!(
            "MLS object size changed in storage"
        )));
    }
    let bytes = response
        .body
        .collect()
        .await
        .map_err(|error| AppError::Internal(anyhow::anyhow!("Read MLS object stream: {error}")))?
        .into_bytes();
    if bytes.len() != size as usize || Sha256::digest(&bytes).as_slice() != digest {
        return Err(AppError::Internal(anyhow::anyhow!(
            "MLS object checksum did not match"
        )));
    }
    Ok((
        [
            (header::CONTENT_TYPE, "application/octet-stream"),
            (header::CACHE_CONTROL, "no-store"),
        ],
        bytes,
    ))
}

fn key(group: Uuid, object: Uuid) -> String {
    format!("{group}/{object}")
}

fn private_bucket(state: &AppState) -> String {
    let hash = format!("{:x}", Sha256::digest(state.config.s3_bucket.as_bytes()));
    format!("diffract-mls-{}", &hash[..24])
}

async fn ensure_bucket(state: &AppState, bucket: &str) -> AppResult<()> {
    if state
        .s3_client
        .head_bucket()
        .bucket(bucket)
        .send()
        .await
        .is_err()
    {
        let created = state.s3_client.create_bucket().bucket(bucket).send().await;
        if let Err(error) = created {
            // More than one first uploader can race to provision this bucket.
            if state
                .s3_client
                .head_bucket()
                .bucket(bucket)
                .send()
                .await
                .is_err()
            {
                return Err(AppError::Internal(anyhow::anyhow!(
                    "Create private MLS bucket: {error}"
                )));
            }
        }
    }
    Ok(())
}

async fn member(pool: &PgPool, account: Uuid, group: Uuid) -> AppResult<()> {
    let allowed: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM mls_group_members WHERE group_id = $1 AND account_id = $2)",
    )
    .bind(group)
    .bind(account)
    .fetch_one(pool)
    .await?;
    if !allowed {
        return Err(AppError::Forbidden);
    }
    Ok(())
}
