use axum::{
    extract::{Path, State},
    http::StatusCode,
    Json,
};
use uuid::Uuid;

use super::{models::*, repo};
use crate::{
    errors::AppResult, middleware::auth::AuthUser, modules::messenger::models::WsServerMessage,
    state::AppState,
};

pub async fn list(State(state): State<AppState>, user: AuthUser) -> AppResult<Json<Vec<Plugin>>> {
    Ok(Json(repo::list(&state.db, user.user_id).await?))
}

pub async fn by_author(
    State(state): State<AppState>,
    user: AuthUser,
    Path(username): Path<String>,
) -> AppResult<Json<Vec<PluginCard>>> {
    Ok(Json(
        repo::by_author(&state.db, user.user_id, &username).await?,
    ))
}

pub async fn overview(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<Overview>> {
    Ok(Json(repo::overview(&state.db, user.user_id, id).await?))
}

pub async fn like(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<Likes>> {
    Ok(Json(
        repo::set_liked(&state.db, user.user_id, id, true).await?,
    ))
}

pub async fn unlike(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<Likes>> {
    Ok(Json(
        repo::set_liked(&state.db, user.user_id, id, false).await?,
    ))
}

pub async fn default_source(
    State(state): State<AppState>,
    user: AuthUser,
) -> AppResult<Json<Option<Source>>> {
    Ok(Json(repo::default_source(&state.db, user.user_id).await?))
}

pub async fn set_default(
    State(state): State<AppState>,
    user: AuthUser,
    Json(req): Json<Selection>,
) -> AppResult<StatusCode> {
    repo::set_default(&state.db, user.user_id, Some(req.version_id)).await?;
    Ok(notify(&state, user.user_id).await)
}

pub async fn reset_default(State(state): State<AppState>, user: AuthUser) -> AppResult<StatusCode> {
    repo::set_default(&state.db, user.user_id, None).await?;
    Ok(notify(&state, user.user_id).await)
}

pub async fn detail(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<Detail>> {
    Ok(Json(repo::detail(&state.db, user.user_id, id).await?))
}

pub async fn source(
    State(state): State<AppState>,
    user: AuthUser,
    Path((id, version)): Path<(Uuid, Uuid)>,
) -> AppResult<Json<Source>> {
    Ok(Json(
        repo::source(&state.db, user.user_id, id, version).await?,
    ))
}

async fn notify(state: &AppState, user: Uuid) -> StatusCode {
    state
        .hub
        .send_to_user(user, WsServerMessage::PluginLibraryChanged)
        .await;
    StatusCode::NO_CONTENT
}

pub async fn create(
    State(state): State<AppState>,
    user: AuthUser,
    Json(req): Json<SavePlugin>,
) -> AppResult<Json<Uuid>> {
    let id = repo::save(&state.db, user.user_id, None, req).await?;
    notify(&state, user.user_id).await;
    Ok(Json(id))
}

pub async fn save(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
    Json(req): Json<SavePlugin>,
) -> AppResult<StatusCode> {
    repo::save(&state.db, user.user_id, Some(id), req).await?;
    Ok(notify(&state, user.user_id).await)
}

pub async fn delete(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> AppResult<StatusCode> {
    repo::delete(&state.db, user.user_id, id).await?;
    Ok(notify(&state, user.user_id).await)
}

pub async fn stable(
    State(state): State<AppState>,
    user: AuthUser,
    Path((id, version)): Path<(Uuid, Uuid)>,
    Json(req): Json<Stability>,
) -> AppResult<StatusCode> {
    repo::set_stable(&state.db, user.user_id, id, version, req.stable).await?;
    Ok(notify(&state, user.user_id).await)
}

pub async fn select(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
    Json(req): Json<Selection>,
) -> AppResult<StatusCode> {
    repo::select(&state.db, user.user_id, id, req.version_id).await?;
    Ok(notify(&state, user.user_id).await)
}

pub async fn mark(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
    Json(req): Json<Mark>,
) -> AppResult<StatusCode> {
    repo::mark(&state.db, user.user_id, id, req).await?;
    Ok(notify(&state, user.user_id).await)
}

pub async fn remove(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> AppResult<StatusCode> {
    repo::remove(&state.db, user.user_id, id).await?;
    Ok(notify(&state, user.user_id).await)
}
