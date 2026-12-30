use sqlx::PgPool;
use uuid::Uuid;

use super::models::NotificationResponse;
use crate::errors::AppResult;

pub struct NotificationsRepo;

impl NotificationsRepo {
    pub async fn get_for_user(
        pool: &PgPool,
        user_id: Uuid,
        unread_only: bool,
        offset: i64,
        limit: i64,
        device_id: Option<Uuid>,
    ) -> AppResult<Vec<NotificationResponse>> {
        let notifications = sqlx::query_as(
            r#"
            SELECT n.id, n.notification_type, n.data, n.is_read, n.created_at,
                   CASE WHEN m.id IS NOT NULL AND (dc.device_id IS NOT NULL
                             OR (m.sender_device_id IS NULL AND m.encrypted_content <> 'e2ee'))
                        THEN jsonb_build_object(
                            'id', m.id, 'chat_id', m.chat_id, 'sender_id', m.sender_id,
                            'sender_username', n.data->>'username',
                            'sender_device_id', m.sender_device_id,
                            'message_type', m.message_type, 'created_at', m.created_at,
                            'encrypted_content', COALESCE(dc.encrypted_content, m.encrypted_content),
                            'nonce', COALESCE(dc.nonce, m.nonce))
                   END AS message
            FROM notifications n
            LEFT JOIN chat_members member ON member.user_id = n.user_id
                 AND n.notification_type = 'message' AND member.chat_id = (n.data->>'chat_id')::uuid
            LEFT JOIN messages m ON m.chat_id = member.chat_id AND m.id = (n.data->>'message_id')::uuid
            LEFT JOIN user_devices device ON device.id = $5 AND device.user_id = n.user_id
            LEFT JOIN message_device_ciphertexts dc ON dc.message_id = m.id AND dc.device_id = device.id
            WHERE n.user_id = $1 AND (NOT $2 OR NOT n.is_read)
            ORDER BY n.created_at DESC
            OFFSET $3 LIMIT $4
            "#,
        )
        .bind(user_id)
        .bind(unread_only)
        .bind(offset)
        .bind(limit)
        .bind(device_id)
        .fetch_all(pool)
        .await?;
        Ok(notifications)
    }

    pub async fn mark_read(pool: &PgPool, id: Uuid, user_id: Uuid) -> AppResult<()> {
        sqlx::query("UPDATE notifications SET is_read = TRUE WHERE id = $1 AND user_id = $2")
            .bind(id)
            .bind(user_id)
            .execute(pool)
            .await?;
        Ok(())
    }

    pub async fn mark_all_read(pool: &PgPool, user_id: Uuid) -> AppResult<()> {
        sqlx::query(
            "UPDATE notifications SET is_read = TRUE WHERE user_id = $1 AND is_read = FALSE",
        )
        .bind(user_id)
        .execute(pool)
        .await?;
        Ok(())
    }

    pub async fn unread_count(pool: &PgPool, user_id: Uuid) -> AppResult<i64> {
        let count: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM notifications WHERE user_id = $1 AND is_read = FALSE",
        )
        .bind(user_id)
        .fetch_one(pool)
        .await?;
        Ok(count)
    }
}
