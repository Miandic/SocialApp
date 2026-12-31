use axum::{
    extract::{Path, State},
    routing::{get, put},
    Json, Router,
};
use serde::{Deserialize, Deserializer, Serialize};
use uuid::Uuid;

use crate::errors::{AppError, AppResult};
use crate::middleware::auth::AuthUser;
use crate::modules::messenger::models::WsServerMessage;
use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/", get(read).patch(update))
        .route("/authors/{id}", put(grant).delete(revoke))
}

#[derive(Deserialize, Serialize, sqlx::Type)]
#[serde(rename_all = "lowercase")]
#[sqlx(type_name = "autoplay_mode", rename_all = "lowercase")]
enum Mode {
    All,
    Trusted,
    None,
}

#[derive(Serialize, sqlx::FromRow)]
struct Trust {
    messages: Mode,
    posts: Mode,
    authors: Vec<Uuid>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Patch {
    #[serde(default, deserialize_with = "present_mode")]
    messages: Option<Mode>,
    #[serde(default, deserialize_with = "present_mode")]
    posts: Option<Mode>,
}

// Only omitted keys mean "unchanged". Reject explicit nulls.
fn present_mode<'de, D: Deserializer<'de>>(input: D) -> Result<Option<Mode>, D::Error> {
    Mode::deserialize(input).map(Some)
}

async fn read(State(state): State<AppState>, user: AuthUser) -> AppResult<Json<Trust>> {
    let settings = sqlx::query_as(
        "SELECT message_autoplay AS messages, post_autoplay AS posts,
                ARRAY(SELECT author_id FROM trusted_authors
                      WHERE user_id = $1 ORDER BY author_id) AS authors
         FROM users WHERE id = $1",
    )
    .bind(user.user_id)
    .fetch_optional(&state.db)
    .await?
    .ok_or_else(|| AppError::NotFound("User not found".into()))?;
    Ok(Json(settings))
}

async fn updated(state: AppState, user: AuthUser, changed: bool) -> AppResult<Json<Trust>> {
    if changed {
        state
            .hub
            .send_to_user(user.user_id, WsServerMessage::TrustChanged)
            .await;
    }
    read(State(state), user).await
}

async fn update(
    State(state): State<AppState>,
    user: AuthUser,
    Json(patch): Json<Patch>,
) -> AppResult<Json<Trust>> {
    if patch.messages.is_none() && patch.posts.is_none() {
        return Err(AppError::Validation("Specify messages or posts".into()));
    }
    sqlx::query(
        "UPDATE users SET message_autoplay = COALESCE($2, message_autoplay),
                          post_autoplay = COALESCE($3, post_autoplay)
         WHERE id = $1",
    )
    .bind(user.user_id)
    .bind(patch.messages)
    .bind(patch.posts)
    .execute(&state.db)
    .await?;
    updated(state, user, true).await
}

async fn grant(
    State(state): State<AppState>,
    user: AuthUser,
    Path(author): Path<Uuid>,
) -> AppResult<Json<Trust>> {
    if user.user_id == author {
        return Err(AppError::Validation("Cannot trust yourself".into()));
    }
    let result = sqlx::query(
        "INSERT INTO trusted_authors (user_id, author_id) VALUES ($1, $2)
         ON CONFLICT DO NOTHING",
    )
    .bind(user.user_id)
    .bind(author)
    .execute(&state.db)
    .await
    .map_err(|error| match error {
        sqlx::Error::Database(ref e) if e.is_foreign_key_violation() => {
            AppError::NotFound("User not found".into())
        }
        other => other.into(),
    })?;
    updated(state, user, result.rows_affected() > 0).await
}

async fn revoke(
    State(state): State<AppState>,
    user: AuthUser,
    Path(author): Path<Uuid>,
) -> AppResult<Json<Trust>> {
    let result = sqlx::query("DELETE FROM trusted_authors WHERE user_id = $1 AND author_id = $2")
        .bind(user.user_id)
        .bind(author)
        .execute(&state.db)
        .await?;
    updated(state, user, result.rows_affected() > 0).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::modules::messenger::hub::ConnectionHub;
    use serde_json::{from_str, json, to_value};

    #[test]
    fn patch_preserves_omitted_modes_and_rejects_invalid_fields() {
        let patch = from_str::<Patch>(r#"{"posts":"none"}"#).unwrap();
        assert!(patch.messages.is_none());
        assert!(matches!(patch.posts, Some(Mode::None)));
        for input in [
            r#"{"messages":"all","posts":null}"#,
            r#"{"messages":"everyone"}"#,
            r#"{"posts":true}"#,
            r#"{"authors":[]}"#,
            r#"{"user_id":"other","posts":"all"}"#,
        ] {
            assert!(from_str::<Patch>(input).is_err(), "{input}");
        }
    }

    #[test]
    fn trust_response_uses_author_ids_and_independent_modes() {
        let author = Uuid::new_v4();
        let trust = Trust {
            messages: Mode::Trusted,
            posts: Mode::All,
            authors: vec![author],
        };
        assert_eq!(
            to_value(trust).unwrap(),
            json!({"messages":"trusted","posts":"all","authors":[author.to_string()]})
        );
    }

    #[tokio::test]
    async fn trust_event_reaches_only_the_owners_devices() {
        let hub = ConnectionHub::new();
        let owner = Uuid::new_v4();
        let mut phone = hub.register(owner, Uuid::new_v4()).await;
        let mut desktop = hub.register(owner, Uuid::new_v4()).await;
        let other = hub.register(Uuid::new_v4(), Uuid::new_v4()).await;
        hub.send_to_user(owner, WsServerMessage::TrustChanged).await;
        for receiver in [&mut phone, &mut desktop] {
            assert_eq!(
                to_value(receiver.try_recv().unwrap()).unwrap(),
                json!({"type":"trust_changed"})
            );
        }
        assert!(other.is_empty());
    }
}
