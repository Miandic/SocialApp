use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use uuid::Uuid;

use crate::errors::{AppError, AppResult};
use crate::modules::media::links::{self, Media};

const MAX_DOCUMENT_BYTES: usize = 64 * 1024;

// Only writes require this schema. Pass stored JSON through on reads so clients
// can still display content for an unsupported document version.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PostDocument<'a> {
    version: u8,
    html: &'a str,
    css: &'a str,
    js: &'a str,
    preview: &'a str,
    #[serde(default)]
    media: Vec<Value>,
}

#[derive(Debug, Deserialize)]
pub struct CreatePostRequest {
    pub content: Option<String>,
    pub document: Option<Value>,
    pub media_urls: Option<Vec<String>>,
}

impl CreatePostRequest {
    /// Old clients see the document's own fallback text, even if a separate
    /// content field was supplied. Never interpret author code on the server.
    pub fn validated(&self) -> AppResult<(&str, Media)> {
        let Some(document) = &self.document else {
            let content = self.content.as_deref().unwrap_or_default();
            if !(1..=5000).contains(&content.chars().count()) || content.contains('\0') {
                return Err(AppError::Validation(
                    "Post content must be 1-5000 characters without NUL".into(),
                ));
            }
            return Ok((content, Media::new()));
        };

        // Serde also accepts positional arrays for structs. Require an object.
        if !document.is_object() {
            return Err(AppError::Validation(
                "Expected a post document object".into(),
            ));
        }
        let doc = PostDocument::deserialize(document)
            .map_err(|_| AppError::Validation("Invalid post document fields".into()))?;
        if doc.version != 1 {
            return Err(AppError::Validation(
                "Unsupported post document version".into(),
            ));
        }
        if [doc.html, doc.css, doc.js, doc.preview]
            .iter()
            .any(|text| text.contains('\0'))
        {
            return Err(AppError::Validation(
                "Post document cannot contain NUL".into(),
            ));
        }
        if doc.html.trim().is_empty() && doc.js.trim().is_empty() {
            return Err(AppError::Validation(
                "Post document requires HTML or JavaScript".into(),
            ));
        }
        if doc.preview.trim().is_empty() || doc.preview.chars().count() > 180 {
            return Err(AppError::Validation("Invalid post preview".into()));
        }
        // Match TextEncoder(JSON.stringify(document)), independent of wire
        // whitespace and JSONB's reordering and formatting of object keys.
        let bytes = serde_json::to_vec(document).map_err(anyhow::Error::from)?;
        if bytes.len() > MAX_DOCUMENT_BYTES {
            return Err(AppError::Validation("Post document exceeds 64 KiB".into()));
        }
        Ok((doc.preview, links::descriptors(&doc.media)?))
    }
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct PostResponse {
    pub id: Uuid,
    #[sqlx(flatten)]
    pub author: PostAuthor,
    pub content: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub document: Option<Value>,
    pub media_urls: Vec<String>,
    pub like_count: i32,
    pub repost_count: i32, // reserved — repost functionality not yet implemented
    pub is_liked: bool,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct PostAuthor {
    #[sqlx(rename = "author_id")]
    pub id: Uuid,
    pub username: String,
    pub display_name: Option<String>,
    pub avatar_url: Option<String>,
}

#[allow(dead_code)] // updated_at needed for full row deserialization; not read in handlers
#[derive(Debug, sqlx::FromRow)]
pub struct PostRow {
    pub id: Uuid,
    pub author_id: Uuid,
    pub content: String,
    pub document: Option<Value>,
    pub media_urls: Option<Vec<String>>,
    pub like_count: i32,
    pub repost_count: i32,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Deserialize)]
pub struct FeedParams {
    pub before: Option<DateTime<Utc>>,
    pub limit: Option<i64>,
}

impl FeedParams {
    pub fn limit(&self) -> i64 {
        self.limit.unwrap_or(20).clamp(1, 50)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn document() -> Value {
        json!({"preview":"Привет", "js":"", "html":"<b>Привет</b>", "css":"", "version":1})
    }

    fn request(body: Value) -> CreatePostRequest {
        serde_json::from_value(body).unwrap()
    }

    #[test]
    fn plain_posts_keep_full_text_and_legacy_attachments() {
        let text = "🌐".repeat(5000);
        let post = request(json!({"content":text, "media_urls":["/image.jpg"]}));
        assert_eq!(post.validated().unwrap().0, text);
        assert!(post.document.is_none());
        assert_eq!(post.media_urls.unwrap(), ["/image.jpg"]);
        for body in [
            json!({}),
            json!({"content":""}),
            json!({"content":text + "!"}),
        ] {
            assert!(request(body).validated().is_err());
        }
    }

    #[test]
    fn interactive_posts_use_the_snapshot_preview() {
        let post = request(json!({"document":document(), "content":"other"}));
        assert_eq!(post.validated().unwrap().0, "Привет");
        assert_eq!(post.document.unwrap(), document());
        let mut doc = document();
        doc["html"] = json!("");
        doc["js"] = json!("throw new Error()");
        doc["preview"] = json!("🌐".repeat(180));
        let post = request(json!({"document":doc}));
        assert_eq!(post.validated().unwrap().0, "🌐".repeat(180));
    }

    #[test]
    fn public_media_is_validated_before_storage() {
        let mut doc = document();
        let id = Uuid::new_v4();
        doc["media"] = json!([{"id":id, "ref":Uuid::new_v4(), "name":"pic.png",
            "type":"image/png", "size":40}]);
        let post = request(json!({"document":doc}));
        assert_eq!(post.validated().unwrap().1[&id], 40);
        doc["media"][0]["key"] = json!("private");
        assert!(request(json!({"document":doc})).validated().is_err());
    }

    #[test]
    fn invalid_documents_cannot_fall_back_to_plain_text() {
        let invalid = |doc| {
            let post = request(json!({"document":doc, "content":"valid text"}));
            assert!(matches!(post.validated(), Err(AppError::Validation(_))));
        };
        invalid(json!([1, "html", "", "", "text"]));
        for key in ["version", "html", "css", "js", "preview"] {
            let mut doc = document();
            doc.as_object_mut().unwrap().remove(key);
            invalid(doc);
        }
        for (key, value) in [
            ("version", json!(2)),
            ("version", json!("1")),
            ("css", json!(false)),
            ("js", json!("\0")),
            ("html", json!(" \n")),
            ("preview", json!(" ")),
            ("preview", json!("🌐".repeat(181))),
            ("extra", json!(true)),
            ("media", json!(null)),
        ] {
            let mut doc = document();
            doc[key] = value;
            invalid(doc);
        }
    }

    #[test]
    fn byte_limit_counts_escaped_compact_utf8_only() {
        let mut doc = document();
        doc["css"] = json!("/* 🌐 \"\n */");
        let padding = MAX_DOCUMENT_BYTES - serde_json::to_vec(&doc).unwrap().len();
        doc["js"] = json!("x".repeat(padding));
        let pretty = serde_json::to_string_pretty(&json!({"document":doc})).unwrap();
        let post: CreatePostRequest = serde_json::from_str(&pretty).unwrap();
        assert_eq!(post.validated().unwrap().0, "Привет");
        doc["js"] = json!("x".repeat(padding + 1));
        assert!(request(json!({"document":doc})).validated().is_err());
    }
}
