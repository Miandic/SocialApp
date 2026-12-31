use super::*;
use base64::{engine::general_purpose::STANDARD, Engine};
use std::collections::HashSet;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Envelope {
    sealed: u8,
    sender: Uuid,
    data: String,
    iv: String,
    keys: Vec<Copy>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Copy {
    device_id: Uuid,
    encrypted_content: String,
    nonce: String,
}

fn decoded(value: &str) -> Option<usize> {
    STANDARD.decode(value).ok().map(|bytes| bytes.len())
}

pub(super) fn payload(value: Value, encrypted: bool) -> AppResult<(String, i32)> {
    let text = value.to_string();
    if !encrypted {
        let n = text.len() as i32;
        return Ok((text, n));
    }
    let error = || invalid("Expected a sealed value");
    let e: Envelope = serde_json::from_value(value).map_err(|_| error())?;
    let mut ids = HashSet::new();
    if e.sealed != 1
        || decoded(&e.iv) != Some(12)
        || !(1..=64).contains(&e.keys.len())
        || e.keys.iter().any(|k| {
            !ids.insert(k.device_id)
                || decoded(&k.nonce) != Some(12)
                || decoded(&k.encrypted_content) != Some(60)
        })
        || !ids.contains(&e.sender)
    {
        return Err(error());
    }
    let bytes = decoded(&e.data).filter(|n| *n > 16).ok_or_else(error)? - 16;
    Ok((text, bytes as i32))
}

pub(super) fn parse(text: &str) -> AppResult<Value> {
    serde_json::from_str(text).map_err(|e| AppError::Internal(e.into()))
}

pub(super) fn empty(version: Option<i64>) -> Value {
    if version == Some(0) {
        json!({"unchanged":true})
    } else {
        json!({"value":null,"version":0})
    }
}

impl Scope {
    pub(super) async fn get(
        &self,
        db: &mut PgConnection,
        owner: Option<Uuid>,
        key: &str,
        if_version: Option<i64>,
    ) -> AppResult<Value> {
        let data = sqlx::query_as::<_, (i64, Option<String>)>(
            "SELECT version, CASE WHEN version IS DISTINCT FROM $4 THEN payload END
             FROM plugin_values WHERE instance_id=$1 AND owner IS NOT DISTINCT FROM $2 AND key=$3",
        )
        .bind(self.instance)
        .bind(owner)
        .bind(key)
        .bind(if_version)
        .fetch_optional(db)
        .await?;
        let Some((version, payload)) = data else {
            return Ok(empty(if_version));
        };
        if if_version == Some(version) {
            return Ok(json!({"unchanged":true}));
        }
        let value = payload.as_deref().map(parse).transpose()?;
        Ok(json!({"value":value,"version":version}))
    }

    pub(super) async fn write(
        &self,
        db: &mut PgConnection,
        owner: Option<Uuid>,
        key: &str,
        value: Option<Value>,
        expected: Option<i64>,
    ) -> AppResult<Value> {
        if self.encrypted && !key.is_empty() && decoded(key) != Some(32) {
            return Err(invalid("Expected a private key digest"));
        }
        let previous: i64 = sqlx::query_scalar(
            "SELECT version FROM plugin_values
             WHERE instance_id=$1 AND owner IS NOT DISTINCT FROM $2 AND key=$3",
        )
        .bind(self.instance)
        .bind(owner)
        .bind(key)
        .fetch_optional(&mut *db)
        .await?
        .unwrap_or(0);
        // Snapshot version is the last event included, never a separate, mutable cursor.
        let version = if key.is_empty() {
            let through = expected.ok_or_else(|| invalid("Missing snapshot cursor"))?;
            if through <= previous {
                return Err(AppError::Conflict("Stale snapshot".into()));
            }
            through
        } else {
            if expected.is_some_and(|v| v != previous) {
                return Err(AppError::Conflict("Stale version".into()));
            }
            if previous == 0 && value.is_none() {
                return Ok(json!({"version":0}));
            }
            previous + 1
        };
        let (text, bytes) = match value {
            Some(data) => {
                let (text, n) = payload(data, self.encrypted)?;
                (Some(text), n)
            }
            None => (None, 0),
        };
        sqlx::query(
            "INSERT INTO plugin_values(instance_id, owner, key, version, payload, bytes)
             VALUES($1,$2,$3,$4,$5,$6)
             ON CONFLICT(instance_id, owner, key) DO UPDATE SET version=$4, payload=$5, bytes=$6",
        )
        .bind(self.instance)
        .bind(owner)
        .bind(key)
        .bind(version)
        .bind(text)
        .bind(bytes)
        .execute(&mut *db)
        .await?;
        let limit: i64 = if owner.is_some() {
            64 * 1024
        } else {
            256 * 1024
        };
        // Check the resulting size in the same transaction. Tombstones count against
        // key count to keep versions monotonic without permitting unbounded growth.
        let areas = sqlx::query_as::<_, (Option<bool>, i64, i64, i64)>(
            "SELECT v.instance_id=$1,count(*),sum(bytes),coalesce(sum(octet_length(payload)),0)
            FROM plugin_values v JOIN plugin_instances i ON i.id=v.instance_id
            WHERE (i.post_id=$2 OR i.message_id=$3) AND v.owner IS NOT DISTINCT FROM $4
            GROUP BY GROUPING SETS ((v.instance_id=$1),())",
        )
        .bind(self.instance)
        .bind(self.post)
        .bind(self.message)
        .bind(owner)
        .fetch_all(db)
        .await?;
        for (local, count, total, wire) in areas {
            let factor = match local {
                Some(true) => 1,
                None => 4,
                Some(false) => continue,
            };
            if count > 128 * factor
                || total > limit * factor
                || wire > (limit * 2 + 512 * 1024) * factor
            {
                return Err(quota());
            }
        }
        Ok(json!({"version":version}))
    }
}
