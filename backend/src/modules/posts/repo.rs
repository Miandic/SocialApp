use chrono::{DateTime, Utc};
use serde_json::Value;
use sqlx::PgPool;
use uuid::Uuid;

use crate::errors::{AppError, AppResult};
use crate::modules::media::links;
use super::models::{PostResponse, PostRow};

pub struct PostsRepo;

impl PostsRepo {
    pub async fn create(
        pool: &PgPool,
        author_id: Uuid,
        content: &str,
        document: Option<&Value>,
        media_urls: &[String],
        media: &links::Media,
    ) -> AppResult<PostRow> {
        let mut tx = pool.begin().await?;
        let post = sqlx::query_as::<_, PostRow>(
            r#"
            INSERT INTO posts (author_id, content, media_urls, document)
            VALUES ($1, $2, $3, $4)
            RETURNING *
            "#,
        )
        .bind(author_id)
        .bind(content)
        .bind(media_urls)
        .bind(document)
        .fetch_one(&mut *tx)
        .await?;
        links::attach(&mut tx, author_id, links::Owner::Post(post.id), media).await?;
        tx.commit().await?;
        Ok(post)
    }

    pub async fn find_by_id(pool: &PgPool, id: Uuid) -> AppResult<Option<PostRow>> {
        let post = sqlx::query_as::<_, PostRow>("SELECT * FROM posts WHERE id = $1")
            .bind(id)
            .fetch_optional(pool)
            .await?;
        Ok(post)
    }

    pub async fn delete(pool: &PgPool, id: Uuid, author_id: Uuid) -> AppResult<bool> {
        let result = sqlx::query("DELETE FROM posts WHERE id = $1 AND author_id = $2")
            .bind(id)
            .bind(author_id)
            .execute(pool)
            .await?;
        Ok(result.rows_affected() > 0)
    }

    pub async fn set_liked(
        pool: &PgPool,
        user_id: Uuid,
        post_id: Uuid,
        liked: bool,
    ) -> AppResult<i32> {
        let mut tx = pool.begin().await?;

        // Serialize changes to each post so the returned count includes committed likes.
        let post = sqlx::query_scalar::<_, Uuid>("SELECT id FROM posts WHERE id = $1 FOR NO KEY UPDATE")
            .bind(post_id)
            .fetch_optional(&mut *tx)
            .await?;
        if post.is_none() {
            return if liked {
                Err(AppError::NotFound("Post not found".into()))
            } else {
                Ok(0)
            };
        }

        let change = if liked {
            "INSERT INTO post_likes (user_id, post_id) VALUES ($1, $2) ON CONFLICT DO NOTHING"
        } else {
            "DELETE FROM post_likes WHERE user_id = $1 AND post_id = $2"
        };
        sqlx::query(change)
            .bind(user_id)
            .bind(post_id)
            .execute(&mut *tx)
            .await?;

        let count = sqlx::query_scalar(
            "UPDATE posts SET like_count = (SELECT COUNT(*) FROM post_likes WHERE post_id = $1) WHERE id = $1 RETURNING like_count",
        )
        .bind(post_id)
        .fetch_one(&mut *tx)
        .await?;

        tx.commit().await?;
        Ok(count)
    }

    pub async fn is_liked(pool: &PgPool, user_id: Uuid, post_id: Uuid) -> AppResult<bool> {
        let exists: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM post_likes WHERE user_id = $1 AND post_id = $2)",
        )
        .bind(user_id)
        .bind(post_id)
        .fetch_one(pool)
        .await?;
        Ok(exists)
    }

    /// Chronological feed: own posts + posts from followed users, cursor-based pagination.
    /// The OR condition is wrapped in parens so the AND created_at < $2 applies to both
    /// branches — without parens, SQL operator precedence (AND > OR) would skip the
    /// date filter for followed-user posts and break pagination.
    pub async fn feed(
        pool: &PgPool,
        user_id: Uuid,
        before: Option<DateTime<Utc>>,
        limit: i64,
    ) -> AppResult<Vec<PostRow>> {
        let before = before.unwrap_or_else(Utc::now);
        let posts = sqlx::query_as::<_, PostRow>(
            r#"
            SELECT p.* FROM posts p
            WHERE (p.author_id IN (SELECT following_id FROM follows WHERE follower_id = $1)
                OR p.author_id = $1)
              AND p.created_at < $2
            ORDER BY p.created_at DESC
            LIMIT $3
            "#,
        )
        .bind(user_id)
        .bind(before)
        .bind(limit)
        .fetch_all(pool)
        .await?;
        Ok(posts)
    }

    pub async fn user_posts(
        pool: &PgPool,
        viewer: Uuid,
        username: &str,
        before: Option<DateTime<Utc>>,
        limit: i64,
    ) -> AppResult<Vec<PostResponse>> {
        let posts = sqlx::query_as(
            r#"
            SELECT p.id, p.author_id, u.username, u.display_name, u.avatar_url,
                p.content, p.document, COALESCE(p.media_urls, '{}') AS media_urls,
                p.like_count, p.repost_count, p.created_at,
                EXISTS(SELECT 1 FROM post_likes WHERE post_id = p.id AND user_id = $1) AS is_liked
            FROM posts p JOIN users u ON u.id = p.author_id
            WHERE u.username = $2 AND p.created_at < $3
            ORDER BY p.created_at DESC
            LIMIT $4
            "#,
        )
        .bind(viewer)
        .bind(username)
        .bind(before.unwrap_or_else(Utc::now))
        .bind(limit)
        .fetch_all(pool)
        .await?;
        Ok(posts)
    }
}
