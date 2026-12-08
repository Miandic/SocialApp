use anyhow::{ensure, Context, Result};
use diffract_mls_wire::{Addition, Binary, DeviceWelcome, Event, PublicDevice, PACKAGE_BATCH};
use openmls_rust_crypto::OpenMlsRustCrypto;
use uuid::Uuid;

use crate::protocol::{devices, Identity};

use super::{encrypt_content, new_room, Contact, Room, SecureClient};

impl SecureClient {
    pub(super) fn sync_pending_addition(&mut self, id: Uuid) -> Result<()> {
        let Some(frame) = self.local.rooms[&id].pending_addition.clone() else {
            return Ok(());
        };
        let addition = frame
            .addition
            .as_ref()
            .context("Missing pending admission")?;
        let event = match self.relay.send(id, &frame) {
            Ok(event) => event,
            Err(error) => {
                let retry = self.reconcile_send(id, error);
                let room = &self.local.rooms[&id];
                if retry.is_err()
                    && !room.blocked
                    && room.pending_addition.as_ref() == Some(&frame)
                    && self
                        .relay
                        .reserve_device_package(addition.target, addition.reservation)
                        .is_ok_and(|package| package.is_none())
                {
                    // The exact Commit was not accepted and its unused package expired.
                    return self.change(|local, provider| {
                        let room = local.rooms.get_mut(&id).context("Missing secure room")?;
                        devices::discard(provider, id)?;
                        room.pending_addition = None;
                        room.reserved_addition = None;
                        Ok(())
                    });
                }
                return retry;
            }
        };
        if event.sender != self.relay.account()
            || event.frame != frame
            || addition.after.checked_add(1) != Some(event.sequence)
        {
            self.block(id)?;
            anyhow::bail!("The relay did not confirm the original device Commit");
        }
        self.pull(id)
    }

    pub(super) fn maybe_add_device(&mut self, id: Uuid, publication: &PublicDevice) -> Result<()> {
        let room = &self.local.rooms[&id];
        let account = self.relay.account();
        if room.pending_addition.is_some()
            || !room.pending.is_empty()
            || room.admitted.contains_key(&account)
        {
            return Ok(());
        }
        let accounts = self.accounts(&room.group).collect::<Vec<_>>();
        let existing = room.reserved_addition;
        if existing.is_none() && self.relay.device_package_count(publication.device)? == 0 {
            return Ok(());
        }
        let directories = self.check_directories(accounts)?.into_values().collect();
        let reservation = match existing {
            Some(reservation) => reservation,
            None => self.change(|local, _| {
                let reservation = Uuid::new_v4();
                local
                    .rooms
                    .get_mut(&id)
                    .context("Missing secure room")?
                    .reserved_addition = Some(reservation);
                Ok(reservation)
            })?,
        };
        let Some(package) = self
            .relay
            .reserve_device_package(publication.device, reservation)?
        else {
            return self.change(|local, _| {
                local
                    .rooms
                    .get_mut(&id)
                    .context("Missing secure room")?
                    .reserved_addition = None;
                Ok(())
            });
        };
        self.change(|local, provider| {
            let room = local.rooms.get_mut(&id).context("Missing secure room")?;
            let mut admitted = room.admitted.clone();
            admitted.insert(account, publication.clone());
            let addition = Addition {
                target: publication.device,
                after: room.cursor,
                reservation,
                package: package.reference.clone(),
                directories,
                additional_devices: admitted.into_iter().collect(),
                welcome: Binary(vec![]),
                admission: Binary(vec![]),
            };
            room.pending_addition = Some(devices::stage(
                provider,
                &local.identity,
                &room.group,
                addition,
                &package,
            )?);
            Ok(())
        })?;
        self.sync_pending_addition(id)
    }

    pub(super) fn sync_additional_inbox(
        &mut self,
        publication: &PublicDevice,
        errors: &mut Vec<String>,
    ) -> Result<()> {
        self.replenish_device_packages(publication)?;
        for offer in self.relay.device_welcomes(publication.device)? {
            if let Err(error) = self.join_on_additional(offer) {
                errors.push(error.to_string());
            }
        }
        Ok(())
    }

    fn replenish_device_packages(&mut self, publication: &PublicDevice) -> Result<()> {
        if self.local.package_upload.is_empty()
            && self.relay.device_package_count(publication.device)? < 3
        {
            let directory = self.own_directory()?.clone();
            self.change(|local, provider| {
                for _ in 0..PACKAGE_BATCH {
                    local.package_upload.push(devices::make_package(
                        provider,
                        &local.identity,
                        &directory,
                        publication,
                    )?);
                }
                Ok(())
            })?;
        }
        if !self.local.package_upload.is_empty() {
            self.relay
                .upload_device_packages(publication.device, &self.local.package_upload)?;
            self.change(|local, _| {
                local.package_upload.clear();
                Ok(())
            })?;
        }
        Ok(())
    }

    fn join_on_additional(&mut self, offer: DeviceWelcome) -> Result<()> {
        let id = offer.group.creation.group;
        if let Some(room) = self.local.rooms.get(&id) {
            ensure!(
                room.group == offer.group,
                "The relay changed an existing secure conversation"
            );
            return Ok(());
        }
        let managing = self.own_directory()?.clone();
        self.change(|local, provider| {
            devices::join(provider, &local.identity, &managing, &offer)?;
            let addition = offer
                .event
                .frame
                .addition
                .context("Missing signed Welcome admission")?;
            let mut room = new_room(offer.group);
            room.cursor = offer.event.sequence;
            room.epoch = offer.event.frame.epoch + 1;
            room.admitted = addition.additional_devices.into_iter().collect();
            for directory in addition.directories {
                if directory.account == managing.account {
                    continue;
                }
                let contact = local
                    .contacts
                    .entry(directory.account)
                    .or_insert_with(|| Contact {
                        name: format!("Verified {}", &directory.account.simple().to_string()[..8]),
                        directory: directory.clone(),
                    });
                ensure!(
                    contact.directory == directory,
                    "Your managing device previously verified a different contact key"
                );
            }
            local.rooms.insert(id, room);
            Ok(())
        })
    }
}

pub(super) fn apply_addition(
    room: &mut Room,
    identity: &Identity,
    provider: &OpenMlsRustCrypto,
    event: Event,
    own_echo: bool,
) -> Result<()> {
    let id = room.group.creation.group;
    if own_echo {
        ensure!(
            room.pending_addition.as_ref() == Some(&event.frame),
            "The relay changed the pending device Commit"
        );
    } else if room.pending_addition.is_some() {
        devices::discard(provider, id)?;
    }
    devices::apply(provider, &room.group, &event, own_echo)?;
    room.admitted = event
        .frame
        .addition
        .context("Missing authenticated device admission")?
        .additional_devices
        .into_iter()
        .collect();
    room.cursor = event.sequence;
    room.epoch = room
        .epoch
        .checked_add(1)
        .context("Unexpected epoch overflow")?;
    room.pending_addition = None;
    if own_echo {
        room.reserved_addition = None;
    }
    for pending in &mut room.pending {
        ensure!(
            pending.sequence.is_none(),
            "The relay acknowledged a message outside its original epoch"
        );
        pending.frame =
            encrypt_content(provider, identity, id, pending.frame.id, &pending.content)?;
    }
    Ok(())
}
