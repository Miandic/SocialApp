use super::*;
use storage::{parse, payload};

const MAX_EVENTS: i64 = 10000;
const MAX_BYTES: i64 = 2 * 1024 * 1024;
const MAX_WIRE: i64 = 8 * 1024 * 1024;

impl Scope {
    pub(super) async fn append(
        &self,
        db: &mut PgConnection,
        value: Value,
        action: Uuid,
        overflow: Overflow,
    ) -> AppResult<Value> {
        let prior: Option<i64> = sqlx::query_scalar(
            "SELECT seq FROM plugin_events WHERE instance_id=$1 AND user_id=$2 AND action_id=$3",
        )
        .bind(self.instance)
        .bind(self.user)
        .bind(action)
        .fetch_optional(&mut *db)
        .await?;
        if let Some(seq) = prior {
            return Ok(json!({"seq":seq}));
        }
        if !self.encrypted && !value["type"].as_str().is_some_and(|s| name(s, 128)) {
            return Err(invalid("Invalid event type"));
        }
        let (text, bytes) = payload(value, self.encrypted)?;
        if bytes > 4096 {
            return Err(quota());
        }
        let wire = text.len() as i32;
        let (seq, count, size, wire_size) = sqlx::query_as::<_, (i64, i32, i32, i32)>(
            "UPDATE plugin_instances SET head=head+1,event_count=event_count+1,
            event_bytes=event_bytes+$2,event_wire_bytes=event_wire_bytes+$3
            WHERE id=$1 RETURNING head,event_count,event_bytes,event_wire_bytes",
        )
        .bind(self.instance)
        .bind(bytes)
        .bind(wire)
        .fetch_one(&mut *db)
        .await?;
        if count as i64 > MAX_EVENTS || size as i64 > MAX_BYTES || wire_size as i64 > MAX_WIRE {
            if overflow == Overflow::Reject {
                return Err(quota());
            }
            // Find the shortest prefix that frees enough space, before inserting the new event.
            let through: i64 = sqlx::query_scalar(
                "SELECT seq FROM (
                SELECT seq, sum(bytes) OVER (ORDER BY seq) AS freed,
                    sum(octet_length(payload)) OVER (ORDER BY seq) AS freed_wire
                FROM plugin_events WHERE instance_id=$1 AND payload IS NOT NULL
            ) p WHERE freed >= $2 AND freed_wire >= $3 ORDER BY seq LIMIT 1",
            )
            .bind(self.instance)
            .bind(size as i64 - MAX_BYTES)
            .bind(wire_size as i64 - MAX_WIRE)
            .fetch_one(&mut *db)
            .await?;
            self.clear(db, through, true).await?;
        }
        let (entries, total, wire_total) = sqlx::query_as::<_, (i64, i64, i64)>(
            "SELECT sum(event_count),sum(event_bytes),sum(event_wire_bytes) FROM plugin_instances
             WHERE post_id=$1 OR message_id=$2",
        )
        .bind(self.post)
        .bind(self.message)
        .fetch_one(&mut *db)
        .await?;
        if entries > 4 * MAX_EVENTS || total > 4 * MAX_BYTES || wire_total > 4 * MAX_WIRE {
            return Err(quota());
        }
        sqlx::query(
            "INSERT INTO plugin_events(instance_id, seq, user_id, action_id, payload, bytes)
             VALUES($1,$2,$3,$4,$5,$6)",
        )
        .bind(self.instance)
        .bind(seq)
        .bind(self.user)
        .bind(action)
        .bind(text)
        .bind(bytes)
        .execute(&mut *db)
        .await?;
        if seq > 2 * MAX_EVENTS {
            sqlx::query("DELETE FROM plugin_events WHERE instance_id=$1 AND seq=$2")
                .bind(self.instance)
                .bind(seq - 2 * MAX_EVENTS)
                .execute(db)
                .await?;
        }
        Ok(json!({"seq":seq}))
    }

    async fn clear(&self, db: &mut PgConnection, through: i64, dropped: bool) -> AppResult<()> {
        sqlx::query(
            "WITH prefix AS (
            SELECT count(*) AS n, sum(bytes) AS total, sum(octet_length(payload)) AS wire
            FROM plugin_events WHERE instance_id=$1 AND seq<=$2 AND payload IS NOT NULL
        ) UPDATE plugin_instances SET event_count=event_count-prefix.n,
            event_bytes=event_bytes-coalesce(prefix.total,0),
            event_wire_bytes=event_wire_bytes-coalesce(prefix.wire,0),
            dropped_through=CASE WHEN $3 THEN $2 ELSE dropped_through END
            FROM prefix WHERE id=$1",
        )
        .bind(self.instance)
        .bind(through)
        .bind(dropped)
        .execute(&mut *db)
        .await?;
        sqlx::query(
            "UPDATE plugin_events SET payload=NULL, bytes=0
             WHERE instance_id=$1 AND seq<=$2 AND payload IS NOT NULL",
        )
        .bind(self.instance)
        .bind(through)
        .execute(db)
        .await?;
        Ok(())
    }

    pub(super) async fn compact(
        &self,
        db: &mut PgConnection,
        through: i64,
        value: Value,
    ) -> AppResult<Value> {
        let (head, dropped) = sqlx::query_as::<_, (i64, i64)>(
            "SELECT head,dropped_through FROM plugin_instances WHERE id=$1",
        )
        .bind(self.instance)
        .fetch_one(&mut *db)
        .await?;
        if through <= 0 || through > head || through < dropped {
            return Err(invalid("Invalid snapshot cursor"));
        }
        self.write(db, None, "", Some(value), Some(through)).await?;
        self.clear(db, through, false).await?;
        Ok(json!({"through":through}))
    }

    pub(super) async fn read(&self, db: &mut PgConnection, after: i64) -> AppResult<Value> {
        let dropped: i64 =
            sqlx::query_scalar("SELECT dropped_through FROM plugin_instances WHERE id=$1")
                .bind(self.instance)
                .fetch_one(&mut *db)
                .await?;
        let snapshot = sqlx::query_as::<_, (i64, String)>(
            "SELECT version,payload FROM plugin_values
            WHERE instance_id=$1 AND owner IS NULL AND key='' AND version>$2",
        )
        .bind(self.instance)
        .bind(after)
        .fetch_optional(&mut *db)
        .await?;
        let snapshot = match snapshot {
            Some((through, text)) => json!({"through":through,"value":parse(&text)?}),
            None => Value::Null,
        };
        let page = sqlx::query_as::<_, (i64, Uuid, String)>(
            "SELECT seq, user_id, payload FROM plugin_events
             WHERE instance_id=$1 AND seq>$2 AND payload IS NOT NULL ORDER BY seq LIMIT 101",
        )
        .bind(self.instance)
        .bind(after)
        .fetch_all(db)
        .await?;
        let mut events = Vec::new();
        let mut bytes = 0;
        let mut more = false;
        for (seq, user, text) in page {
            bytes += text.len();
            if events.len() >= 100 || bytes > 512 * 1024 {
                more = true;
                break;
            }
            events.push(json!({"seq":seq,"userId":user,"value":parse(&text)?}));
        }
        Ok(json!({"events":events,"snapshot":snapshot,"hasMore":more,"droppedThrough":dropped}))
    }
}
