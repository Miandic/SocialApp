use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::{types::Json, FromRow};
use uuid::Uuid;

use crate::errors::{AppError, AppResult};

#[derive(Serialize, FromRow)]
pub struct Plugin {
    pub id: Uuid,
    pub author_id: Uuid,
    pub username: String,
    pub name: String,
    pub description: String,
    pub cover: String,
    pub deleted: bool,
    pub has_draft: bool,
    pub revision: i32,
    pub version_id: Option<Uuid>,
    pub version: Option<i32>,
    pub kind: Option<String>,
    #[sqlx(json)]
    pub uniforms: Vec<Value>,
    pub supports_quick_input: bool,
    pub is_default: bool,
    pub is_favorite: bool,
    pub last_used_at: Option<DateTime<Utc>>,
}

#[derive(Deserialize, Serialize)]
pub struct Version {
    pub id: Uuid,
    pub version: i32,
    pub stable: bool,
    pub created_at: DateTime<Utc>,
}

#[derive(Serialize, FromRow)]
pub struct Likes {
    pub like_count: i64,
    pub is_liked: bool,
}

// Public cards always describe the latest release, even for the author.
#[derive(Serialize, FromRow)]
pub struct PluginCard {
    pub id: Uuid,
    pub username: String,
    pub name: String,
    pub description: String,
    pub cover: String,
    pub kind: String,
    pub version: i32,
    #[serde(flatten)]
    #[sqlx(flatten)]
    pub likes: Likes,
}

#[derive(Serialize, FromRow)]
pub struct Overview {
    #[serde(flatten)]
    #[sqlx(flatten)]
    pub card: PluginCard,
    #[sqlx(json)]
    pub versions: Vec<Version>,
    pub pinned_version_id: Option<Uuid>,
}

#[derive(Serialize, FromRow)]
pub struct Detail {
    #[serde(flatten)]
    #[sqlx(flatten)]
    pub plugin: Plugin,
    #[sqlx(json)]
    pub versions: Vec<Version>,
    pub draft: Option<Json<Source>>,
}

#[derive(Serialize, Deserialize, FromRow)]
pub struct Source {
    pub kind: String,
    pub html: String,
    pub css: String,
    pub js: String,
    #[serde(default)]
    #[sqlx(json)]
    pub uniforms: Vec<Value>,
    #[serde(default)]
    pub resources: Vec<String>,
}

#[derive(Deserialize)]
pub struct SavePlugin {
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub cover: String,
    pub source: Source,
    pub release: bool,
    #[serde(default)]
    pub stable: bool,
    pub revision: Option<i32>,
    pub import_id: Option<Uuid>,
}

impl SavePlugin {
    pub fn validate(&self) -> AppResult<()> {
        let s = &self.source;
        if self.name.trim().is_empty()
            || self.name.chars().count() > 80
            || self.description.chars().count() > 2000
            || self.cover.len() > 2048
        {
            return Err(AppError::Validation(
                "Проверьте название, описание и обложку".into(),
            ));
        }
        if !matches!(s.kind.as_str(), "Inline" | "Block" | "Modifier") {
            return Err(AppError::Validation("Неизвестный способ вставки".into()));
        }
        if s.html.len() + s.css.len() + s.js.len() > 65536
            || s.resources.len() > 64
            || s.resources.iter().any(|url| url.len() > 2048)
        {
            return Err(AppError::Validation(
                "Проверьте размер шаблона, параметры и ресурсы".into(),
            ));
        }
        super::uniforms::validate(s, self.release)?;
        if self.release {
            if s.html.trim().is_empty() && s.js.trim().is_empty() {
                return Err(AppError::Validation("Добавьте HTML или JavaScript".into()));
            }
            if s.html.contains("{{selection}}") != (s.kind == "Modifier") {
                return Err(AppError::Validation(
                    "Поле {{selection}} обязательно только для Modifier".into(),
                ));
            }
        }
        Ok(())
    }
}

#[derive(Deserialize)]
pub struct Stability {
    pub stable: bool,
}

#[derive(Deserialize)]
pub struct Selection {
    pub version_id: Uuid,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Mark {
    Favorite(bool),
    Used(Uuid),
}
