use axum::{
    extract::{Multipart, Query, State},
    Json,
};
use serde::Deserialize;

use crate::errors::{AppError, AppResult};
use crate::middleware::auth::AuthUser;
use crate::state::AppState;

use super::models::UploadResponse;
use super::service::MediaService;

const MAX_FILE_SIZE: usize = 200 * 1024 * 1024; // 200MB

#[derive(Deserialize)]
pub struct UploadQuery {
    #[serde(default)]
    download: bool,
}

pub async fn upload(
    State(state): State<AppState>,
    _user: AuthUser,
    Query(query): Query<UploadQuery>,
    mut multipart: Multipart,
) -> AppResult<Json<Vec<UploadResponse>>> {
    let mut uploads = Vec::new();

    while let Ok(Some(field)) = multipart.next_field().await {
        let content_type: String = field
            .content_type()
            .unwrap_or("application/octet-stream")
            .to_string();
        let download_name = query.download.then(|| field.file_name().unwrap_or("file").to_owned());

        let data: bytes::Bytes = field
            .bytes()
            .await
            .map_err(|e| AppError::BadRequest(format!("Failed to read file: {e}")))?;

        if data.len() > MAX_FILE_SIZE {
            return Err(AppError::BadRequest("File too large (max 200MB)".into()));
        }

        let (url, key) = MediaService::upload(
            &state.s3_client,
            &state.config.media_public_base_url,
            &state.config.s3_bucket,
            &content_type,
            download_name.as_deref(),
            data.to_vec(),
        )
        .await?;

        uploads.push(UploadResponse { url, key });
    }

    if uploads.is_empty() {
        return Err(AppError::BadRequest("No files uploaded".into()));
    }

    Ok(Json(uploads))
}
