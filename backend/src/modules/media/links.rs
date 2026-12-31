use serde::Deserialize;
use serde_json::Value;
use sqlx::PgConnection;
use std::collections::{BTreeMap, HashSet};
use uuid::Uuid;

use super::resources::{member, missing, MAX_BYTES};
use crate::errors::{AppError, AppResult};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Descriptor {
    r#ref: Uuid,
    id: Uuid,
    name: String,
    r#type: String,
    size: usize,
}

fn invalid() -> AppError {
    AppError::Validation("Invalid media descriptor".into())
}

pub type Media = BTreeMap<Uuid, usize>;

pub fn descriptors(items: &[Value]) -> AppResult<Media> {
    if items.len() > 64 {
        return Err(invalid());
    }
    let mut result = Media::new();
    let mut refs = HashSet::new();
    for item in items {
        if !item.is_object()
            || ["ref", "id"]
                .iter()
                .any(|key| item[*key].as_str().is_none_or(|value| value.len() != 36))
        {
            return Err(invalid());
        }
        let d = Descriptor::deserialize(item).map_err(|_| invalid())?;
        if !refs.insert(d.r#ref)
            || d.name.trim().is_empty()
            || d.name.chars().count() > 255
            || d.name.contains('\0')
            || !(1..=127).contains(&d.r#type.len())
            || !d.r#type.bytes().all(|b| (32..=126).contains(&b))
            || d.size > MAX_BYTES
            || result
                .insert(d.id, d.size)
                .is_some_and(|size| size != d.size)
        {
            return Err(invalid());
        }
    }
    Ok(result)
}

pub fn plugin(resources: &[String]) -> AppResult<Media> {
    let entries = resources
        .iter()
        .filter_map(|s| s.strip_prefix("media:"))
        .map(serde_json::from_str)
        .collect::<Result<Vec<Value>, _>>()
        .map_err(|_| invalid())?;
    descriptors(&entries)
}

pub enum Owner {
    Post(Uuid),
    Version(Uuid),
    Draft(Uuid),
    Message { id: Uuid, chat: Uuid },
}

pub async fn message(
    conn: &mut PgConnection,
    user: Uuid,
    id: Uuid,
    chat: Uuid,
    ids: &[Uuid],
) -> AppResult<()> {
    if ids.len() > 64 {
        return Err(invalid());
    }
    let media = ids.iter().map(|&id| (id, 0)).collect();
    attach(conn, user, Owner::Message { id, chat }, &media).await
}

pub async fn attach(
    conn: &mut PgConnection,
    user: Uuid,
    owner: Owner,
    media: &Media,
) -> AppResult<()> {
    if media.is_empty() {
        return Ok(());
    }
    let (post, message, version, draft, chat) = match owner {
        Owner::Post(id) => (Some(id), None, None, None, None),
        Owner::Version(id) => (None, None, Some(id), None, None),
        Owner::Draft(id) => (None, None, None, Some(id), None),
        Owner::Message { id, chat } => {
            member(conn, chat, user).await?;
            (None, Some(id), None, None, Some(chat))
        }
    };
    // Lock in stable order, then check visibility in a fresh READ COMMITTED
    // snapshot. A concurrent deletion either wins or observes our new link.
    let ids: Vec<_> = media.keys().copied().collect();
    let rows: Vec<(Uuid, i32)> = sqlx::query_as(
        "SELECT id,byte_size FROM media_resources
        WHERE id=ANY($1) AND (chat_id IS NULL OR chat_id=$2) ORDER BY id FOR UPDATE",
    )
    .bind(&ids)
    .bind(chat)
    .fetch_all(&mut *conn)
    .await?;
    if rows.len() != ids.len() {
        return Err(missing());
    }
    // A public upload must already be published to be reused in chat.
    let allowed: bool = sqlx::query_scalar(
        "SELECT bool_and(readable_media(id,$2,$3,
        $3::uuid IS NULL OR chat_id IS NOT NULL)) FROM media_resources WHERE id=ANY($1)",
    )
    .bind(&ids)
    .bind(user)
    .bind(chat)
    .fetch_one(&mut *conn)
    .await?;
    if !allowed {
        return Err(missing());
    }
    if chat.is_none() && rows.iter().any(|(id, size)| media[id] != *size as usize) {
        return Err(invalid());
    }
    sqlx::query(
        "INSERT INTO media_links(resource_id,post_id,message_id,version_id,draft_id)
        SELECT id,$2,$3,$4,$5 FROM unnest($1::uuid[]) AS u(id) ON CONFLICT DO NOTHING",
    )
    .bind(&ids)
    .bind(post)
    .bind(message)
    .bind(version)
    .bind(draft)
    .execute(&mut *conn)
    .await?;
    sqlx::query("DELETE FROM media_uploads WHERE resource_id=ANY($1) AND user_id=$2")
        .bind(&ids)
        .bind(user)
        .execute(conn)
        .await?;
    Ok(())
}

pub async fn prune_draft(conn: &mut PgConnection, id: Uuid, keep: Option<&Media>) -> AppResult<()> {
    let ids: Vec<_> = keep.into_iter().flat_map(|m| m.keys().copied()).collect();
    sqlx::query("DELETE FROM media_links WHERE draft_id=$1 AND NOT(resource_id=ANY($2))")
        .bind(id)
        .bind(ids)
        .execute(conn)
        .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn item() -> Value {
        json!({"ref":Uuid::new_v4(),"id":Uuid::new_v4(),"name":"a.png","type":"image/png","size":12})
    }

    #[test]
    fn references_are_per_document_and_preserve_legacy_strings() {
        let a = item();
        let mut b = a.clone();
        b["ref"] = json!(Uuid::new_v4());
        assert_eq!(
            plugin(&["old".into(), format!("media:{a}"), format!("media:{b}")])
                .unwrap()
                .len(),
            1
        );
        assert!(descriptors(&[a.clone(), a.clone()]).is_err());
        b["size"] = json!(123);
        assert!(descriptors(&[a, b]).is_err());
    }

    #[test]
    fn never_accept_private_fields_or_invalid_descriptors() {
        for key in ["key", "iv", "url", "chat_id"] {
            let mut a = item();
            a[key] = json!("private");
            assert!(plugin(&[format!("media:{a}")]).is_err());
            assert!(descriptors(&[a]).is_err());
        }
        for (key, value) in [
            ("size", json!(MAX_BYTES + 1)),
            ("id", json!("bad")),
            ("ref", json!("bad")),
            ("name", json!("")),
            ("type", json!("非")),
        ] {
            let mut a = item();
            a[key] = value;
            assert!(descriptors(&[a]).is_err());
        }
        assert!(plugin(&["media:invalid".into()]).is_err());
    }
}
