pub mod handlers;
pub mod models;
pub mod repo;

use axum::{
    routing::{delete, get, post},
    Router,
};
use crate::state::AppState;
use crate::modules::{plugins, posts};

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/{username}", get(handlers::get_profile))
        .route("/{username}/plugins", get(plugins::by_author))
        .route("/{username}/posts", get(posts::handlers::by_author))
        .route("/profile", get(handlers::get_profile).patch(handlers::update_profile))
        .route("/{username}/follow", post(handlers::follow))
        .route("/{username}/follow", delete(handlers::unfollow))
        .route("/{username}/followers", get(handlers::get_followers))
        .route("/{username}/following", get(handlers::get_following))
}
