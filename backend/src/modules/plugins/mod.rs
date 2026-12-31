mod handlers;
mod models;
mod repo;
mod uniforms;

pub use handlers::by_author;
pub(crate) use models::PluginCard;
pub(crate) use repo::search;

use axum::{
    extract::DefaultBodyLimit,
    routing::{get, put},
    Router,
};

use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/", get(handlers::list).post(handlers::create))
        .route(
            "/default",
            get(handlers::default_source)
                .put(handlers::set_default)
                .delete(handlers::reset_default),
        )
        .route(
            "/{id}",
            get(handlers::detail)
                .put(handlers::save)
                .delete(handlers::delete),
        )
        .route("/{id}/versions/{version_id}", get(handlers::source))
        .route("/{id}/overview", get(handlers::overview))
        .route(
            "/{id}/like",
            axum::routing::post(handlers::like).delete(handlers::unlike),
        )
        .route("/{id}/versions/{version_id}/stable", put(handlers::stable))
        .route(
            "/{id}/library",
            put(handlers::select)
                .patch(handlers::mark)
                .delete(handlers::remove),
        )
        .layer(DefaultBodyLimit::max(256 * 1024))
}
