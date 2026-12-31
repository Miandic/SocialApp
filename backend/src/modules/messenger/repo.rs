use chrono::{DateTime, Utc};
use sqlx::PgPool;
use uuid::Uuid;

use crate::errors::AppResult;
use crate::modules::media::links;

use super::models::*;

pub struct MessengerRepo;

impl MessengerRepo {
    // ─── Chats ───

    pub async fn saved_chat(pool: &PgPool, owner: Uuid) -> AppResult<ChatRow> {
        // The unique constraint serializes first use on multiple devices.
        // Publish the chat and its only member together.
        let mut tx = pool.begin().await?;
        let created = sqlx::query_as::<_, ChatRow>(
            "INSERT INTO chats (saved_owner_id) VALUES ($1) \
             ON CONFLICT (saved_owner_id) DO NOTHING RETURNING *",
        )
        .bind(owner)
        .fetch_optional(&mut *tx)
        .await?;
        let chat = if let Some(chat) = created {
            sqlx::query("INSERT INTO chat_members (chat_id, user_id, role) VALUES ($1, $2, 'admin')")
                .bind(chat.id)
                .bind(owner)
                .execute(&mut *tx)
                .await?;
            chat
        } else {
            sqlx::query_as("SELECT * FROM chats WHERE saved_owner_id = $1")
                .bind(owner)
                .fetch_one(&mut *tx)
                .await?
        };
        tx.commit().await?;
        Ok(chat)
    }

    pub async fn create_chat(
        pool: &PgPool,
        name: Option<&str>,
        is_group: bool,
    ) -> AppResult<ChatRow> {
        let chat = sqlx::query_as::<_, ChatRow>(
            "INSERT INTO chats (name, is_group) VALUES ($1, $2) RETURNING *",
        )
        .bind(name)
        .bind(is_group)
        .fetch_one(pool)
        .await?;
        Ok(chat)
    }

    pub async fn add_chat_member(
        pool: &PgPool,
        chat_id: Uuid,
        user_id: Uuid,
        role: &str,
    ) -> AppResult<()> {
        sqlx::query(
            "INSERT INTO chat_members (chat_id, user_id, role) VALUES ($1, $2, $3) \
             ON CONFLICT DO NOTHING",
        )
        .bind(chat_id)
        .bind(user_id)
        .bind(role)
        .execute(pool)
        .await?;
        Ok(())
    }

    pub async fn get_user_chats(pool: &PgPool, user_id: Uuid) -> AppResult<Vec<ChatRow>> {
        let chats = sqlx::query_as::<_, ChatRow>(
            r#"
            SELECT c.* FROM chats c
            JOIN chat_members cm ON cm.chat_id = c.id
            WHERE cm.user_id = $1
            ORDER BY (c.saved_owner_id IS NOT NULL) DESC, c.created_at DESC
            "#,
        )
        .bind(user_id)
        .fetch_all(pool)
        .await?;
        Ok(chats)
    }

    pub async fn get_chat_members(pool: &PgPool, chat_id: Uuid) -> AppResult<Vec<ChatMemberRow>> {
        let members = sqlx::query_as::<_, ChatMemberRow>(
            "SELECT * FROM chat_members WHERE chat_id = $1",
        )
        .bind(chat_id)
        .fetch_all(pool)
        .await?;
        Ok(members)
    }

    pub async fn is_chat_member(pool: &PgPool, chat_id: Uuid, user_id: Uuid) -> AppResult<bool> {
        let exists: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM chat_members WHERE chat_id = $1 AND user_id = $2)",
        )
        .bind(chat_id)
        .bind(user_id)
        .fetch_one(pool)
        .await?;
        Ok(exists)
    }

    pub async fn find_dm_chat(
        pool: &PgPool,
        user_a: Uuid,
        user_b: Uuid,
    ) -> AppResult<Option<ChatRow>> {
        let chat = sqlx::query_as::<_, ChatRow>(
            r#"
            SELECT c.* FROM chats c
            WHERE c.is_group = FALSE
              AND c.saved_owner_id IS NULL AND $1 <> $2
              AND EXISTS (SELECT 1 FROM chat_members WHERE chat_id = c.id AND user_id = $1)
              AND EXISTS (SELECT 1 FROM chat_members WHERE chat_id = c.id AND user_id = $2)
            "#,
        )
        .bind(user_a)
        .bind(user_b)
        .fetch_optional(pool)
        .await?;
        Ok(chat)
    }

    // ─── Messages ───

    // Keep only a reference. Resolve the recipient's copy at notification read time.
    async fn notify_recipient(conn: &mut sqlx::PgConnection, msg: &MessageRow) -> AppResult<()> {
        if msg.message_type != "interactive" {
            return Ok(());
        }
        sqlx::query(
            r#"
            INSERT INTO notifications (user_id, notification_type, data, created_at)
            SELECT member.user_id, 'message',
                   jsonb_build_object('username', sender.username, 'chat_id', chat.id,
                                      'message_id', $3::uuid), $4
            FROM chats chat
            JOIN chat_members member ON member.chat_id = chat.id
            JOIN users sender ON sender.id = $2
            WHERE chat.id = $1 AND NOT chat.is_group AND chat.saved_owner_id IS NULL
              AND member.user_id <> sender.id
            "#,
        )
        .bind(msg.chat_id)
        .bind(msg.sender_id)
        .bind(msg.id)
        .bind(msg.created_at)
        .execute(conn)
        .await?;
        Ok(())
    }

    pub async fn store_message(
        pool: &PgPool,
        chat_id: Uuid,
        sender_id: Uuid,
        encrypted_content: &str,
        nonce: &str,
        message_type: &str,
        media_ids: &[Uuid],
    ) -> AppResult<MessageRow> {
        let mut tx = pool.begin().await?;
        let message = sqlx::query_as::<_, MessageRow>(
            r#"
            INSERT INTO messages (chat_id, sender_id, encrypted_content, nonce, message_type)
            VALUES ($1, $2, $3, $4, $5)
            RETURNING *
            "#,
        )
        .bind(chat_id)
        .bind(sender_id)
        .bind(encrypted_content)
        .bind(nonce)
        .bind(message_type)
        .fetch_one(&mut *tx)
        .await?;
        links::message(&mut tx, sender_id, message.id, chat_id, media_ids).await?;
        Self::notify_recipient(&mut tx, &message).await?;
        tx.commit().await?;
        Ok(message)
    }

    /// Store a message with per-device ciphertexts in a single transaction.
    /// The `messages` row uses placeholder values; real ciphertexts live in
    /// `message_device_ciphertexts`.
    pub async fn store_message_e2ee(
        pool: &PgPool,
        chat_id: Uuid,
        sender_id: Uuid,
        sender_device_id: Uuid,
        message_type: &str,
        device_ciphertexts: &[DeviceCiphertext],
        media_ids: &[Uuid],
    ) -> AppResult<MessageRow> {
        let mut tx = pool.begin().await?;

        let msg = sqlx::query_as::<_, MessageRow>(
            r#"
            INSERT INTO messages (chat_id, sender_id, sender_device_id, message_type)
            VALUES ($1, $2, $3, $4)
            RETURNING *
            "#,
        )
        .bind(chat_id)
        .bind(sender_id)
        .bind(sender_device_id)
        .bind(message_type)
        .fetch_one(&mut *tx)
        .await?;

        for dc in device_ciphertexts {
            sqlx::query(
                r#"
                INSERT INTO message_device_ciphertexts (message_id, device_id, encrypted_content, nonce)
                VALUES ($1, $2, $3, $4)
                ON CONFLICT (message_id, device_id) DO NOTHING
                "#,
            )
            .bind(msg.id)
            .bind(dc.device_id)
            .bind(&dc.encrypted_content)
            .bind(&dc.nonce)
            .execute(&mut *tx)
            .await?;
        }

        links::message(&mut tx, sender_id, msg.id, chat_id, media_ids).await?;
        Self::notify_recipient(&mut tx, &msg).await?;
        tx.commit().await?;
        Ok(msg)
    }

    /// Fetch message history, attaching the device-specific ciphertext when `device_id`
    /// is supplied.
    pub async fn get_messages(
        pool: &PgPool,
        chat_id: Uuid,
        device_id: Option<Uuid>,
        before: Option<DateTime<Utc>>,
        limit: i64,
    ) -> AppResult<Vec<MessageRow>> {
        let before = before.unwrap_or_else(Utc::now);
        match device_id {
            Some(did) => {
                sqlx::query_as::<_, MessageRow>(
                    r#"
                    SELECT
                        m.id, m.chat_id, m.sender_id, m.sender_device_id, m.message_type, m.created_at,
                        COALESCE(mdc.encrypted_content, m.encrypted_content) AS encrypted_content,
                        COALESCE(mdc.nonce, m.nonce) AS nonce
                    FROM messages m
                    LEFT JOIN message_device_ciphertexts mdc
                        ON mdc.message_id = m.id AND mdc.device_id = $4
                    WHERE m.chat_id = $1 AND m.created_at < $2
                    ORDER BY m.created_at DESC
                    LIMIT $3
                    "#,
                )
                .bind(chat_id)
                .bind(before)
                .bind(limit)
                .bind(did)
                .fetch_all(pool)
                .await
                .map_err(Into::into)
            }
            None => {
                sqlx::query_as::<_, MessageRow>(
                    r#"
                    SELECT id, chat_id, sender_id, sender_device_id, encrypted_content,
                           nonce, message_type, created_at
                    FROM messages
                    WHERE chat_id = $1 AND created_at < $2
                    ORDER BY created_at DESC
                    LIMIT $3
                    "#,
                )
                .bind(chat_id)
                .bind(before)
                .bind(limit)
                .fetch_all(pool)
                .await
                .map_err(Into::into)
            }
        }
    }

    pub async fn update_last_read(
        pool: &PgPool,
        chat_id: Uuid,
        user_id: Uuid,
        message_id: Uuid,
    ) -> AppResult<Option<DateTime<Utc>>> {
        let last_read_at = sqlx::query_scalar(
            r#"
            WITH receipt AS (
                UPDATE chat_members AS member
                SET last_read_message_id = message.id, last_read_at = message.created_at
                FROM messages AS message
                WHERE member.chat_id = $2 AND member.user_id = $3
                  AND message.id = $1 AND message.chat_id = member.chat_id
                  AND (member.last_read_at IS NULL OR member.last_read_at < message.created_at)
                RETURNING member.chat_id, member.last_read_at
            ), seen AS (
                UPDATE notifications n SET is_read = TRUE FROM receipt
                WHERE n.user_id = $3 AND NOT n.is_read AND n.notification_type = 'message'
                  AND n.data->>'chat_id' = receipt.chat_id::text
                  AND n.created_at <= receipt.last_read_at
            )
            SELECT last_read_at FROM receipt
            "#,
        )
        .bind(message_id)
        .bind(chat_id)
        .bind(user_id)
        .fetch_optional(pool)
        .await?;
        Ok(last_read_at)
    }

    pub async fn get_unread_count(pool: &PgPool, chat_id: Uuid, user_id: Uuid) -> AppResult<i64> {
        let count: i64 = sqlx::query_scalar(
            r#"
            SELECT COUNT(*) FROM messages
            WHERE chat_id = $1
              AND sender_id != $2
              AND created_at > COALESCE(
                  (SELECT last_read_at FROM chat_members WHERE chat_id = $1 AND user_id = $2),
                  '-infinity'::timestamptz
              )
            "#,
        )
        .bind(chat_id)
        .bind(user_id)
        .fetch_one(pool)
        .await?;
        Ok(count)
    }

    pub async fn delete_message(
        pool: &PgPool,
        chat_id: Uuid,
        message_id: Uuid,
        sender_id: Uuid,
    ) -> AppResult<bool> {
        let result = sqlx::query(
            "WITH removed AS (
                 DELETE FROM messages WHERE id = $1 AND chat_id = $2 AND sender_id = $3
                 RETURNING id
             ), cleanup AS (
                 DELETE FROM notifications n USING removed
                 WHERE n.notification_type = 'message' AND n.data->>'message_id' = removed.id::text
             )
             SELECT id FROM removed",
        )
        .bind(message_id)
        .bind(chat_id)
        .bind(sender_id)
        .fetch_optional(pool)
        .await?;
        Ok(result.is_some())
    }

    pub async fn get_last_message(
        pool: &PgPool,
        chat_id: Uuid,
        device_id: Option<Uuid>,
    ) -> AppResult<Option<MessageRow>> {
        let msg = match device_id {
            Some(did) => sqlx::query_as::<_, MessageRow>(
                r#"
                SELECT
                    m.id, m.chat_id, m.sender_id, m.sender_device_id, m.message_type, m.created_at,
                    COALESCE(mdc.encrypted_content, m.encrypted_content) AS encrypted_content,
                    COALESCE(mdc.nonce, m.nonce) AS nonce
                FROM messages m
                LEFT JOIN message_device_ciphertexts mdc
                    ON mdc.message_id = m.id AND mdc.device_id = $2
                WHERE m.chat_id = $1
                ORDER BY m.created_at DESC
                LIMIT 1
                "#,
            )
            .bind(chat_id)
            .bind(did)
            .fetch_optional(pool)
            .await?,
            None => sqlx::query_as::<_, MessageRow>(
                "SELECT id, chat_id, sender_id, sender_device_id, encrypted_content, \
                 nonce, message_type, created_at \
                 FROM messages WHERE chat_id = $1 ORDER BY created_at DESC LIMIT 1",
            )
            .bind(chat_id)
            .fetch_optional(pool)
            .await?,
        };
        Ok(msg)
    }
}
