use axum::{
    extract::{DefaultBodyLimit, Path, Query, State},
    routing::{get, post},
    Json, Router,
};
use diffract_mls_wire::{
    Addition, Binary, CreateGroup, Directory, Event, Frame, Group, KeyPackage, Reservation, EPOCH,
    EVENT_PAGE, MAX_APPLICATION_BYTES, MAX_FILE_CIPHERTEXT_BYTES, MAX_KEY_PACKAGE_BYTES,
    MAX_MEMBERS, MAX_ROSTER_BYTES, MAX_WELCOME_BYTES, PACKAGE_BATCH,
};
use serde::Deserialize;
use sqlx::{types::Json as DbJson, PgPool};
use uuid::Uuid;

use crate::{
    errors::{AppError, AppResult},
    middleware::auth::AuthUser,
    state::AppState,
};

mod devices;
mod files;
mod pairings;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/directory", post(publish_directory))
        .route("/accounts/{account}/directory", get(directory))
        .route("/packages", get(package_count).post(publish_packages))
        .route(
            "/accounts/{account}/packages/reserve",
            post(reserve_package),
        )
        .route("/groups", get(groups).post(create_group))
        .route("/groups/{group}/events", get(events).post(append_event))
        .merge(devices::router())
        .nest("/pairings", pairings::router())
        .route(
            "/groups/{group}/files/{object}",
            get(files::download)
                .put(files::upload)
                .layer(DefaultBodyLimit::max(MAX_FILE_CIPHERTEXT_BYTES)),
        )
}

fn invalid(message: &str) -> AppError {
    AppError::BadRequest(message.into())
}

fn conflict(message: &str) -> AppError {
    AppError::Conflict(message.into())
}

fn bounded(binary: &Binary, max: usize) -> bool {
    !binary.0.is_empty() && binary.0.len() <= max
}

async fn get_directory(pool: &PgPool, account: Uuid) -> AppResult<Directory> {
    let (device, roster) = sqlx::query_as::<_, (Uuid, Vec<u8>)>(
        "SELECT device_id, roster FROM mls_directories WHERE account_id = $1",
    )
    .bind(account)
    .fetch_optional(pool)
    .await?
    .ok_or_else(|| AppError::NotFound("No secure device for this account".into()))?;
    Ok(Directory {
        account,
        device,
        roster: Binary(roster),
    })
}

async fn publish_directory(
    State(state): State<AppState>,
    auth: AuthUser,
    Json(value): Json<Directory>,
) -> AppResult<Json<Directory>> {
    if value.account != auth.user_id
        || value.device.is_nil()
        || !bounded(&value.roster, MAX_ROSTER_BYTES)
    {
        return Err(invalid("Invalid MLS directory"));
    }
    sqlx::query("INSERT INTO mls_directories VALUES ($1, $2, $3) ON CONFLICT DO NOTHING")
        .bind(value.account)
        .bind(value.device)
        .bind(&value.roster.0)
        .execute(&state.db)
        .await?;
    let stored = get_directory(&state.db, auth.user_id).await?;
    if value != stored {
        return Err(conflict("This account already has an MLS identity"));
    }
    Ok(Json(stored))
}

async fn directory(
    State(state): State<AppState>,
    _auth: AuthUser,
    Path(account): Path<Uuid>,
) -> AppResult<Json<Directory>> {
    Ok(Json(get_directory(&state.db, account).await?))
}

async fn package_count(State(state): State<AppState>, auth: AuthUser) -> AppResult<Json<i64>> {
    let count = sqlx::query_scalar(
        "SELECT COUNT(*) FROM mls_key_packages WHERE account_id = $1 AND reservation IS NULL AND expires_at > NOW()",
    )
    .bind(auth.user_id)
    .fetch_one(&state.db)
    .await?;
    Ok(Json(count))
}

async fn publish_packages(
    State(state): State<AppState>,
    auth: AuthUser,
    Json(packages): Json<Vec<KeyPackage>>,
) -> AppResult<Json<()>> {
    if packages.is_empty()
        || packages.len() > PACKAGE_BATCH
        || packages.iter().any(|package| {
            package.reference.0.len() != 32 || !bounded(&package.message, MAX_KEY_PACKAGE_BYTES)
        })
    {
        return Err(invalid("Invalid MLS package batch"));
    }
    let mut tx = state.db.begin().await?;
    let account = lock_directory(&mut tx, auth.user_id).await?;
    let available: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM mls_key_packages WHERE account_id = $1 AND reservation IS NULL AND expires_at > NOW()",
    )
    .bind(account)
    .fetch_one(&mut *tx)
    .await?;

    let mut added = 0;
    for package in packages {
        let changed = sqlx::query(
            "INSERT INTO mls_key_packages (account_id, reference, message) VALUES ($1, $2, $3)
             ON CONFLICT DO NOTHING",
        )
        .bind(account)
        .bind(&package.reference.0)
        .bind(&package.message.0)
        .execute(&mut *tx)
        .await?
        .rows_affected();
        if changed == 0 {
            let existing: Vec<u8> = sqlx::query_scalar(
                "SELECT message FROM mls_key_packages WHERE account_id = $1 AND reference = $2",
            )
            .bind(account)
            .bind(&package.reference.0)
            .fetch_one(&mut *tx)
            .await?;
            if existing != package.message.0 {
                return Err(conflict(
                    "MLS package identifier already has different bytes",
                ));
            }
        }
        added += changed as i64;
    }
    if available + added > (2 * PACKAGE_BATCH) as i64 {
        return Err(conflict("MLS package inventory is full"));
    }
    tx.commit().await?;
    Ok(Json(()))
}

async fn lock_directory(connection: &mut sqlx::PgConnection, account: Uuid) -> AppResult<Uuid> {
    sqlx::query_scalar("SELECT account_id FROM mls_directories WHERE account_id = $1 FOR UPDATE")
        .bind(account)
        .fetch_optional(connection)
        .await?
        .ok_or_else(|| AppError::NotFound("No secure device for this account".into()))
}

async fn reserve_package(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(account): Path<Uuid>,
    Json(request): Json<Reservation>,
) -> AppResult<Json<KeyPackage>> {
    if account == auth.user_id || request.request.is_nil() {
        return Err(invalid("Invalid MLS package reservation"));
    }
    let mut tx = state.db.begin().await?;
    lock_directory(&mut tx, account).await?;
    let existing = sqlx::query_as::<_, (Vec<u8>, Vec<u8>, bool)>(
        "SELECT reference, message, expires_at > NOW() FROM mls_key_packages WHERE account_id = $1
         AND reserved_by = $2 AND reservation = $3",
    )
    .bind(account)
    .bind(auth.user_id)
    .bind(request.request)
    .fetch_optional(&mut *tx)
    .await?;
    let (reference, message) = if let Some((reference, message, valid)) = existing {
        if !valid {
            return Err(conflict("The MLS package reservation expired"));
        }
        (reference, message)
    } else {
        sqlx::query_as(
            "UPDATE mls_key_packages SET reserved_by = $2, reservation = $3
             WHERE account_id = $1 AND reference = (
                 SELECT reference FROM mls_key_packages WHERE account_id = $1
                   AND reservation IS NULL AND expires_at > NOW()
                 ORDER BY expires_at, reference LIMIT 1
             ) RETURNING reference, message",
        )
        .bind(account)
        .bind(auth.user_id)
        .bind(request.request)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(|| conflict("The recipient needs to publish more MLS packages"))?
    };
    tx.commit().await?;
    Ok(Json(KeyPackage {
        reference: Binary(reference),
        message: Binary(message),
    }))
}

async fn create_group(
    State(state): State<AppState>,
    auth: AuthUser,
    Json(creation): Json<CreateGroup>,
) -> AppResult<Json<Group>> {
    let mut recipients = creation.recipients.clone();
    recipients.sort_unstable_by_key(|member| member.account);
    if creation.group.is_nil()
        || recipients.is_empty()
        || recipients.len() >= MAX_MEMBERS
        || recipients
            .windows(2)
            .any(|pair| pair[0].account == pair[1].account)
        || recipients.iter().any(|member| {
            member.account == auth.user_id
                || member.package.0.len() != 32
                || member.reservation.is_nil()
        })
        || !bounded(&creation.commit, MAX_WELCOME_BYTES)
        || !bounded(&creation.welcome, MAX_WELCOME_BYTES)
        || !bounded(&creation.admission, MAX_KEY_PACKAGE_BYTES)
    {
        return Err(invalid("Invalid MLS conversation"));
    }

    let mut tx = state.db.begin().await?;
    lock_directory(&mut tx, auth.user_id).await?;
    let direct = if recipients.len() == 1 {
        let other = recipients[0].account;
        (Some(auth.user_id.min(other)), Some(auth.user_id.max(other)))
    } else {
        (None, None)
    };
    let group = creation.group;
    let inserted = sqlx::query(
        "INSERT INTO mls_groups (id, creator_id, direct_low, direct_high, creation)
         VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING",
    )
    .bind(group)
    .bind(auth.user_id)
    .bind(direct.0)
    .bind(direct.1)
    .bind(DbJson(&creation))
    .execute(&mut *tx)
    .await?
    .rows_affected();

    if inserted == 0 {
        let previous = sqlx::query_as::<_, (Uuid, DbJson<CreateGroup>)>(
            "SELECT creator_id, creation FROM mls_groups WHERE id = $1",
        )
        .bind(group)
        .fetch_optional(&mut *tx)
        .await?;
        match previous {
            Some((creator, DbJson(previous)))
                if creator == auth.user_id && previous == creation => {}
            None if direct.0.is_some() => {
                let (creator, DbJson(creation)) = sqlx::query_as::<_, (Uuid, DbJson<CreateGroup>)>(
                    "SELECT creator_id, creation FROM mls_groups
                     WHERE direct_low = $1 AND direct_high = $2",
                )
                .bind(direct.0)
                .bind(direct.1)
                .fetch_one(&mut *tx)
                .await?;
                tx.commit().await?;
                return Ok(Json(Group { creator, creation }));
            }
            _ => return Err(conflict("This MLS conversation already exists")),
        }
    } else {
        for member in &recipients {
            let consumed = sqlx::query(
                "UPDATE mls_key_packages SET group_id = $5 WHERE account_id = $1 AND reference = $2
                 AND reserved_by = $3 AND reservation = $4 AND group_id IS NULL AND expires_at > NOW()",
            )
            .bind(member.account)
            .bind(&member.package.0)
            .bind(auth.user_id)
            .bind(member.reservation)
            .bind(group)
            .execute(&mut *tx)
            .await?
            .rows_affected();
            if consumed != 1 {
                return Err(conflict("MLS package reservation expired or was used"));
            }
        }
        let members: Vec<Uuid> = std::iter::once(auth.user_id)
            .chain(recipients.iter().map(|member| member.account))
            .collect();
        sqlx::query("INSERT INTO mls_group_members SELECT $1, unnest($2::uuid[])")
            .bind(group)
            .bind(members)
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;
    Ok(Json(Group {
        creator: auth.user_id,
        creation,
    }))
}

#[derive(Deserialize)]
struct GroupPage {
    after: Option<Uuid>,
}

async fn groups(
    State(state): State<AppState>,
    auth: AuthUser,
    Query(page): Query<GroupPage>,
) -> AppResult<Json<Vec<Group>>> {
    let rows = sqlx::query_as::<_, (Uuid, DbJson<CreateGroup>)>(
        "SELECT g.creator_id, g.creation FROM mls_groups g
         INNER JOIN mls_group_members m ON m.group_id = g.id
         WHERE m.account_id = $1 AND ($2::uuid IS NULL OR g.id > $2) ORDER BY g.id LIMIT $3",
    )
    .bind(auth.user_id)
    .bind(page.after)
    .bind(EVENT_PAGE as i64)
    .fetch_all(&state.db)
    .await?;
    Ok(Json(
        rows.into_iter()
            .map(|(creator, DbJson(creation))| Group { creator, creation })
            .collect(),
    ))
}

#[derive(Deserialize)]
struct EventPage {
    #[serde(default)]
    after: i64,
}

#[derive(sqlx::FromRow)]
struct EventRow {
    sequence: i64,
    sender_id: Uuid,
    frame_id: Uuid,
    ciphertext: Vec<u8>,
    epoch: i64,
    sender_device: Option<Uuid>,
    addition: Option<DbJson<Addition>>,
}

impl EventRow {
    fn into_event(self) -> Event {
        Event {
            sequence: self.sequence,
            sender: self.sender_id,
            frame: Frame {
                id: self.frame_id,
                epoch: self.epoch,
                ciphertext: Binary(self.ciphertext),
                device: self.sender_device,
                addition: self.addition.map(|row| row.0),
            },
        }
    }
}

async fn events(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(group): Path<Uuid>,
    Query(page): Query<EventPage>,
) -> AppResult<Json<Vec<Event>>> {
    if page.after < 0 {
        return Err(invalid("Invalid MLS event cursor"));
    }
    let allowed: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM mls_group_members WHERE group_id = $1 AND account_id = $2)",
    )
    .bind(group)
    .bind(auth.user_id)
    .fetch_one(&state.db)
    .await?;
    if !allowed {
        return Err(AppError::Forbidden);
    }
    let rows = sqlx::query_as::<_, EventRow>(
        "SELECT * FROM mls_events
         WHERE group_id = $1 AND sequence > $2 ORDER BY sequence LIMIT $3",
    )
    .bind(group)
    .bind(page.after)
    .bind(EVENT_PAGE as i64)
    .fetch_all(&state.db)
    .await?;
    Ok(Json(rows.into_iter().map(EventRow::into_event).collect()))
}

async fn append_event(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(group): Path<Uuid>,
    Json(frame): Json<Frame>,
) -> AppResult<Json<Event>> {
    let max = if frame.addition.is_some() {
        MAX_WELCOME_BYTES
    } else {
        MAX_APPLICATION_BYTES
    };
    if frame.id.is_nil()
        || frame.epoch < EPOCH
        || (frame.epoch > EPOCH && frame.device.is_none())
        || !bounded(&frame.ciphertext, max)
    {
        return Err(invalid("Invalid MLS frame"));
    }
    let mut tx = state.db.begin().await?;
    let (head, epoch, primary) = sqlx::query_as::<_, (i64, i64, Uuid)>(
        "SELECT g.head, g.epoch, d.device_id FROM mls_groups g INNER JOIN mls_group_members m ON m.group_id = g.id
         INNER JOIN mls_directories d ON d.account_id = m.account_id
         WHERE g.id = $1 AND m.account_id = $2 FOR UPDATE OF g",
    )
    .bind(group)
    .bind(auth.user_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(AppError::Forbidden)?;
    let previous = sqlx::query_as::<_, EventRow>(
        "SELECT * FROM mls_events WHERE group_id = $1 AND frame_id = $2",
    )
    .bind(group)
    .bind(frame.id)
    .fetch_optional(&mut *tx)
    .await?;
    if let Some(previous) = previous {
        let event = previous.into_event();
        if event.sender != auth.user_id || event.frame != frame {
            return Err(conflict("MLS frame identifier already has different bytes"));
        }
        tx.commit().await?;
        return Ok(Json(event));
    }
    if frame.epoch != epoch {
        return Err(conflict("MLS epoch changed"));
    }
    if let Some(device) = frame.device.filter(|device| *device != primary) {
        let joined: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM mls_events WHERE group_id = $1 AND sender_id = $2 AND target_device = $3)",
        ).bind(group).bind(auth.user_id).bind(device).fetch_one(&mut *tx).await?;
        if !joined {
            return Err(AppError::Forbidden);
        }
    }
    let mut next_epoch = epoch;
    if let Some(addition) = &frame.addition {
        if frame.device != Some(primary) {
            return Err(AppError::Forbidden);
        }
        if addition.after != head {
            return Err(conflict("MLS journal advanced before the Commit"));
        }
        consume_addition(&mut tx, &frame, group, auth.user_id, addition).await?;
        next_epoch += 1;
    }
    let sequence = head + 1;
    sqlx::query("INSERT INTO mls_events (group_id, sequence, sender_id, frame_id, ciphertext, epoch, sender_device, addition, target_device)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)")
        .bind(group).bind(sequence).bind(auth.user_id).bind(frame.id).bind(&frame.ciphertext.0)
        .bind(frame.epoch).bind(frame.device).bind(frame.addition.as_ref().map(DbJson))
        .bind(frame.addition.as_ref().map(|addition| addition.target)).execute(&mut *tx).await?;
    sqlx::query("UPDATE mls_groups SET head = $2, epoch = $3 WHERE id = $1")
        .bind(group)
        .bind(sequence)
        .bind(next_epoch)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(Json(Event {
        sequence,
        sender: auth.user_id,
        frame,
    }))
}

async fn consume_addition(
    tx: &mut sqlx::PgConnection,
    frame: &Frame,
    group: Uuid,
    account: Uuid,
    addition: &Addition,
) -> AppResult<()> {
    if addition.target.is_nil()
        || addition.reservation.is_nil()
        || addition.package.0.len() != 32
        || !(2..=MAX_MEMBERS).contains(&addition.directories.len())
        || addition.additional_devices.len() > MAX_MEMBERS
        || !bounded(&addition.welcome, MAX_WELCOME_BYTES)
        || !bounded(&addition.admission, MAX_KEY_PACKAGE_BYTES)
    {
        return Err(invalid("Invalid MLS device admission"));
    }
    let (device, roster) = sqlx::query_as::<_, (Uuid, Vec<u8>)>(
        "SELECT device_id, roster FROM mls_directories WHERE account_id = $1",
    )
    .bind(account)
    .fetch_one(&mut *tx)
    .await?;
    diffract_mls_wire::roster::verify_admission(
        &Directory {
            account,
            device,
            roster: Binary(roster),
        },
        group,
        account,
        frame,
    )
    .map_err(|_| invalid("Invalid device admission signature"))?;
    let (_, publication) = addition
        .additional_devices
        .iter()
        .find(|(owner, device)| *owner == account && device.device == addition.target)
        .ok_or_else(|| invalid("Missing signed roster for the admitted device"))?;
    let consumed = sqlx::query("UPDATE mls_device_packages p SET group_id = $4
        FROM mls_additional_devices d WHERE p.device_id = d.device_id AND d.account_id = $1 AND d.device_id = $2
          AND p.reference = $3 AND p.group_id IS NULL AND p.reservation = $5 AND p.expires_at > NOW()
          AND d.publication = $6
          AND NOT EXISTS (SELECT 1 FROM mls_events WHERE group_id = $4 AND target_device = $2)")
        .bind(account).bind(addition.target).bind(&addition.package.0).bind(group).bind(addition.reservation).bind(DbJson(publication))
        .execute(&mut *tx).await?.rows_affected();
    if consumed != 1 {
        return Err(conflict(
            "Device package expired, was consumed, or the device has joined",
        ));
    }
    Ok(())
}
