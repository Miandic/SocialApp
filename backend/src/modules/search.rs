use axum::{
    extract::{Query, State},
    Json,
};
use serde::{Deserialize, Serialize};

use super::{
    plugins,
    users::{models::UserListItem, repo::UsersRepo},
};
use crate::{
    errors::{AppError, AppResult},
    middleware::auth::AuthUser,
    state::AppState,
};

#[derive(Deserialize)]
pub struct SearchParams {
    q: String,
    offset: Option<i64>,
    limit: Option<i64>,
}

#[derive(Serialize, Default)]
pub struct SearchResults {
    users: Vec<UserListItem>,
    plugins: Vec<plugins::PluginCard>,
    has_more: bool,
}

pub async fn search(
    State(state): State<AppState>,
    viewer: AuthUser,
    Query(params): Query<SearchParams>,
) -> AppResult<Json<SearchResults>> {
    let input = params.q.trim();
    let handle = input.strip_prefix('@');
    let term = handle.unwrap_or(input).trim();
    if term.is_empty() {
        return Ok(Json(SearchResults::default()));
    }
    if input.chars().count() > 100 || input.contains('\0') {
        return Err(AppError::Validation("Проверьте поисковый запрос".into()));
    }

    // Both groups use the same page size. Fetch one extra row instead of counting all matches.
    let offset = params.offset.unwrap_or(0).max(0);
    let limit = params.limit.unwrap_or(8).clamp(1, 50);
    let (mut users, mut plugins) = tokio::try_join!(
        UsersRepo::search(&state.db, term, handle.is_some(), offset, limit + 1),
        plugins::search(
            &state.db,
            viewer.user_id,
            term,
            handle.is_some(),
            offset,
            limit + 1
        ),
    )?;
    let limit = limit as usize;
    let has_more = users.len() > limit || plugins.len() > limit;
    users.truncate(limit);
    plugins.truncate(limit);
    Ok(Json(SearchResults {
        users,
        plugins,
        has_more,
    }))
}
