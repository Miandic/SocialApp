pub mod handlers;
pub mod models;
pub mod service;
pub mod resources;
pub(crate) mod links;

use axum::{routing::{get, post}, Router};
use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/upload", post(handlers::upload))
        .route("/resources", post(resources::upload))
        .route("/resources/{id}", get(resources::get))
        .route("/resources/{id}/reuse", post(resources::reuse))
}
