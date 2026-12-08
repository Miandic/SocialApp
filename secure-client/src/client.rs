use std::{
    collections::{BTreeMap, HashMap},
    io::Write,
    path::Path,
};

use anyhow::{anyhow, ensure, Context, Result};
use diffract_mls_wire::{
    Binary, CreateGroup, Directory, Event, Frame, Group, KeyPackage, PublicDevice, Recipient,
    EPOCH, EVENT_PAGE, MAX_MEMBERS, MAX_PLAINTEXT_BYTES, PACKAGE_BATCH,
};
use openmls_rust_crypto::OpenMlsRustCrypto;
use openmls_traits::OpenMlsProvider;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::{
    attachment::{self, Manifest},
    protocol::{self, Identity},
    relay::Relay,
    vault::Vault,
};

mod device_admission;
mod device_pairing;
use device_pairing::DevicePairing;
pub use device_pairing::{PairingRequest, PairingView};

#[derive(Clone, Serialize, Deserialize)]
struct Contact {
    name: String,
    directory: Directory,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct ChatMessage {
    pub id: Uuid,
    pub sender: Uuid,
    pub text: String,
    file: Option<Manifest>,
}

impl ChatMessage {
    pub fn file_name(&self) -> Option<&str> {
        self.file.as_ref().map(|file| file.name.as_str())
    }

    fn new(id: Uuid, sender: Uuid, content: Content) -> Self {
        match content {
            Content::Text(text) => Self {
                id,
                sender,
                text,
                file: None,
            },
            Content::File(file) => Self {
                id,
                sender,
                text: file.name.clone(),
                file: Some(file),
            },
        }
    }
}

#[derive(Clone, Serialize, Deserialize)]
enum Content {
    Text(String),
    File(Manifest),
}

#[derive(Clone, Serialize, Deserialize)]
struct Pending {
    frame: Frame,
    content: Content,
    upload: Option<Binary>,
    sequence: Option<i64>,
}

#[derive(Clone, Serialize, Deserialize)]
struct Room {
    group: Group,
    cursor: i64,
    messages: Vec<ChatMessage>,
    pending: Vec<Pending>,
    #[serde(default)]
    blocked: bool,
    #[serde(default = "initial_epoch")]
    epoch: i64,
    #[serde(default)]
    admitted: BTreeMap<Uuid, PublicDevice>,
    #[serde(default)]
    pending_addition: Option<Frame>,
    #[serde(default)]
    reserved_addition: Option<Uuid>,
}

#[derive(Clone, Serialize, Deserialize)]
struct Settings {
    origin: String,
    identity: Identity,
    contacts: BTreeMap<Uuid, Contact>,
    rooms: BTreeMap<Uuid, Room>,
    drafts: BTreeMap<Uuid, CreateGroup>,
    package_upload: Vec<KeyPackage>,
    #[serde(default)]
    pairing: DevicePairing,
}

type ProviderState = HashMap<Vec<u8>, Vec<u8>>;

#[derive(Serialize, Deserialize)]
struct Checkpoint {
    settings: Settings,
    mls: ProviderState,
}

pub struct SecureClient {
    relay: Relay,
    vault: Vault,
    provider: OpenMlsRustCrypto,
    local: Settings,
    offers: BTreeMap<Uuid, Group>,
    pairing_offer: Option<PairingRequest>,
}

pub struct Conversation {
    pub id: Uuid,
    pub name: String,
    pub history: Vec<ChatMessage>,
    pub queued: Vec<ChatMessage>,
    pub blocked: bool,
}

pub struct Invitation {
    pub id: Uuid,
    pub name: String,
    pub verified: bool,
}

pub struct View {
    pub account: Uuid,
    pub username: String,
    pub code: String,
    pub contacts: Vec<(Uuid, String)>,
    pub pending_conversations: usize,
    pub conversations: Vec<Conversation>,
    pub invitations: Vec<Invitation>,
    pub pairing: PairingView,
}

impl SecureClient {
    pub fn connect(server: &str, username: &str, password: &str) -> Result<Self> {
        Self::connect_profile(server, username, password, false)
    }

    pub fn connect_additional(server: &str, username: &str, password: &str) -> Result<Self> {
        Self::connect_profile(server, username, password, true)
    }

    fn connect_profile(
        server: &str,
        username: &str,
        password: &str,
        additional: bool,
    ) -> Result<Self> {
        let relay = Relay::login(server, username, password)?;
        let namespace = hex::encode(protocol::hash(
            format!("{}|{}", relay.origin(), relay.account()).as_bytes(),
        ));
        let directories = directories::ProjectDirs::from("org", "Diffract", "Secure Chat")
            .context("The OS has no local application data directory")?;
        let mut client = Self::open_profile(
            relay,
            Vault::open(
                &directories
                    .data_local_dir()
                    .join(namespace)
                    .join(if additional {
                        "additional.vault"
                    } else {
                        "account.vault"
                    }),
            )?,
            additional,
        )?;
        if client.local.identity.is_primary() {
            client.enroll()?;
        }
        Ok(client)
    }

    pub fn open(relay: Relay, vault: Vault) -> Result<Self> {
        Self::open_profile(relay, vault, false)
    }

    pub fn open_additional(relay: Relay, vault: Vault) -> Result<Self> {
        Self::open_profile(relay, vault, true)
    }

    fn open_profile(relay: Relay, vault: Vault, additional: bool) -> Result<Self> {
        let provider = OpenMlsRustCrypto::default();
        let local = if let Some(checkpoint) = vault.read::<Checkpoint>()? {
            ensure!(
                checkpoint.settings.origin == relay.origin()
                    && checkpoint.settings.identity.directory.account == relay.account(),
                "The local vault belongs to a different account or server"
            );
            ensure!(
                !additional || !checkpoint.settings.identity.is_primary(),
                "This profile already has a managing device identity"
            );
            restore(&provider, checkpoint.mls)?;
            checkpoint.settings
        } else {
            let local = Settings {
                origin: relay.origin().into(),
                identity: if additional {
                    Identity::additional(relay.account())
                } else {
                    Identity::new(relay.account())?
                },
                contacts: BTreeMap::new(),
                rooms: BTreeMap::new(),
                drafts: BTreeMap::new(),
                package_upload: vec![],
                pairing: DevicePairing::default(),
            };
            vault.write(&Checkpoint {
                settings: local.clone(),
                mls: snapshot(&provider)?,
            })?;
            local
        };
        Ok(Self {
            relay,
            vault,
            provider,
            local,
            offers: BTreeMap::new(),
            pairing_offer: None,
        })
    }

    pub fn enroll(&mut self) -> Result<()> {
        self.require_primary()?;
        let directory = &self.local.identity.directory;
        let published = self.relay.register(directory)?;
        ensure!(
            published == *directory,
            "The relay changed the local cryptographic identity"
        );
        self.replenish()
    }

    pub fn logout(&mut self) -> Result<()> {
        self.relay.logout()
    }

    pub fn verify_contact(&mut self, username: &str, safety_code: &str) -> Result<Uuid> {
        self.own_directory()?;
        let peer = self.relay.profile(username)?;
        ensure!(
            peer.id != self.relay.account(),
            "Select the other person's account"
        );
        let directory = self.relay.directory(peer.id)?;
        ensure!(
            directory.account == peer.id,
            "The relay changed the contact account"
        );
        let safety_code: String = safety_code
            .chars()
            .filter(|ch| !ch.is_whitespace())
            .collect();
        let roster = protocol::roster(&directory)?;
        ensure!(
            safety_code.eq_ignore_ascii_case(&roster.hex_code()),
            "The code does not match the verified contact"
        );
        if let Some(previous) = self.local.contacts.get(&peer.id) {
            ensure!(previous.directory == directory,
                "The contact's identity changed. Existing conversations are locked to the previous identity");
        }
        // The label comes from the user's verification input, not a relay-controlled display name.
        let contact = Contact {
            name: username.into(),
            directory,
        };
        self.change(|local, _| {
            local.contacts.insert(peer.id, contact);
            Ok(peer.id)
        })
    }

    pub fn start(&mut self, mut accounts: Vec<Uuid>) -> Result<Uuid> {
        self.require_primary()?;
        accounts.sort_unstable();
        accounts.dedup();
        ensure!(
            !accounts.is_empty()
                && accounts.len() < MAX_MEMBERS
                && !accounts.contains(&self.relay.account()),
            "Select verified recipients"
        );
        if accounts.len() == 1 {
            if let Some(room) = self.local.rooms.values().find(|room| {
                room.group.creation.recipients.len() == 1
                    && self
                        .accounts(&room.group)
                        .any(|account| account == accounts[0])
            }) {
                return Ok(room.group.creation.group);
            }
            if let Some(pending) = self.local.drafts.values().find(|draft| {
                matches!(draft.recipients.as_slice(), [peer] if peer.account == accounts[0])
            }) {
                return self.publish(pending.group);
            }
        }
        let members = self.check_directories(
            std::iter::once(self.relay.account()).chain(accounts.iter().copied()),
        )?;
        let mut recipients = vec![];
        let mut packages = vec![];
        for account in accounts {
            let reservation = Uuid::new_v4();
            let package = self.relay.reserve(account, reservation)?;
            packages.push(protocol::checked_package(
                &self.provider,
                &package,
                &members[&account],
            )?);
            recipients.push(Recipient {
                account,
                package: package.reference,
                reservation,
            });
        }
        let id = Uuid::new_v4();
        self.change(|local, provider| {
            let mut group = CreateGroup {
                group: id,
                recipients,
                commit: Binary(vec![]),
                welcome: Binary(vec![]),
                admission: Binary(vec![]),
            };
            protocol::create(provider, &local.identity, &mut group, &packages, &members)?;
            local.drafts.insert(id, group);
            Ok(())
        })?;
        // A transport failure leaves the signed offer and pending MLS state available for retry.
        self.publish(id)
    }

    fn publish(&mut self, id: Uuid) -> Result<Uuid> {
        let creation = self
            .local
            .drafts
            .get(&id)
            .context("Pending conversation not found")?
            .clone();
        let group = self.relay.create(&creation)?;
        let accepted = group.creation.group;
        if accepted == id {
            self.confirm(group)?;
        } else {
            let my_account = self.relay.account();
            ensure!(
                matches!(creation.recipients.as_slice(), [peer] if peer.account == group.creator)
                    && matches!(group.creation.recipients.as_slice(), [peer] if peer.account == my_account),
                "Unexpected MLS conversation returned by the relay"
            );
            let directories = self.check_directories(self.accounts(&group).collect::<Vec<_>>())?;
            self.change(|local, provider| {
                if let Some(room) = local.rooms.get(&accepted) {
                    ensure!(
                        room.group == group,
                        "The relay changed the MLS conversation"
                    );
                } else {
                    protocol::accept(provider, &local.identity, &group, &directories)?;
                    local.rooms.insert(accepted, new_room(group));
                }
                protocol::discard_pending(provider, id)?;
                local.drafts.remove(&id);
                Ok(())
            })?;
            self.offers.remove(&accepted);
        }
        Ok(accepted)
    }

    fn confirm(&mut self, group: Group) -> Result<()> {
        let id = group.creation.group;
        ensure!(
            group.creator == self.relay.account()
                && self.local.drafts.get(&id) == Some(&group.creation),
            "The relay did not confirm the same MLS creation"
        );
        let directories = self.check_directories(self.accounts(&group).collect::<Vec<_>>())?;
        self.change(|local, provider| {
            protocol::confirm(provider, &group, &directories)?;
            local.drafts.remove(&id);
            local.rooms.insert(id, new_room(group));
            Ok(())
        })
    }

    pub fn accept(&mut self, id: Uuid) -> Result<()> {
        self.require_primary()?;
        let group = self
            .offers
            .get(&id)
            .context("MLS invitation no longer available")?
            .clone();
        let directories = self.check_directories(self.accounts(&group).collect::<Vec<_>>())?;
        self.change(|local, provider| {
            protocol::accept(provider, &local.identity, &group, &directories)?;
            local.rooms.insert(id, new_room(group));
            Ok(())
        })?;
        self.offers.remove(&id);
        Ok(())
    }

    pub fn queue_text(&mut self, id: Uuid, text: &str) -> Result<Uuid> {
        ensure!(
            !text.trim().is_empty() && text.len() <= MAX_PLAINTEXT_BYTES,
            "Enter a shorter nonempty text message"
        );
        self.queue(id, Content::Text(text.into()), None)
    }

    pub fn queue_file(&mut self, id: Uuid, path: &Path) -> Result<Uuid> {
        let (file, ciphertext) = attachment::seal_file(id, path)?;
        self.queue(id, Content::File(file), Some(Binary(ciphertext)))
    }

    pub fn save_file(&mut self, id: Uuid, message: Uuid, path: &Path) -> Result<()> {
        let manifest = self
            .local
            .rooms
            .get(&id)
            .and_then(|room| {
                room.messages
                    .iter()
                    .find(|entry| entry.id == message)?
                    .file
                    .as_ref()
            })
            .context("No verified attachment in this message")?;
        let ciphertext = self.relay.download_file(id, manifest.id)?;
        let plaintext = manifest.open(id, &ciphertext)?;
        let parent = path.parent().context("Select a destination directory")?;
        let mut staged = tempfile::NamedTempFile::new_in(parent)?;
        staged.write_all(&plaintext)?;
        staged.as_file().sync_all()?;
        staged
            .persist_noclobber(path)
            .context("Save verified attachment to a new file")?;
        Ok(())
    }

    fn queue(&mut self, id: Uuid, content: Content, upload: Option<Binary>) -> Result<Uuid> {
        if self
            .local
            .rooms
            .get(&id)
            .is_some_and(|room| room.pending_addition.is_some())
        {
            self.pull(id)?;
            self.sync_pending_addition(id)?;
        }
        let room = self
            .local
            .rooms
            .get(&id)
            .context("Select a secure conversation")?;
        ensure!(
            !room.blocked,
            "Delivery was paused after an inconsistent MLS journal"
        );
        self.check_directories(self.accounts(&room.group).collect::<Vec<_>>())?;
        let frame_id = Uuid::new_v4();
        self.change(|local, provider| {
            let frame = encrypt_content(provider, &local.identity, id, frame_id, &content)?;
            local
                .rooms
                .get_mut(&id)
                .context("Missing MLS group")?
                .pending
                .push(Pending {
                    frame,
                    content,
                    upload,
                    sequence: None,
                });
            Ok(frame_id)
        })
    }

    pub fn sync(&mut self) -> Result<Vec<String>> {
        let mut errors: Vec<_> = self
            .sync_pairing()
            .err()
            .map(|error| error.to_string())
            .into_iter()
            .collect();
        let publication = match self.sync_device_roster() {
            Ok(device) => device,
            Err(error) => {
                errors.push(error.to_string());
                None
            }
        };
        if !self.local.identity.is_primary() {
            if let Some(publication) = &publication {
                if let Err(error) = self.sync_additional_inbox(publication, &mut errors) {
                    errors.push(error.to_string());
                }
            }
            self.sync_live_rooms(&[], None, &mut errors);
            return Ok(errors);
        }
        self.replenish()?;
        let groups = self.relay.groups()?;
        let mut offers = BTreeMap::new();
        let mut blocked = Vec::new();
        for group in groups {
            let id = group.creation.group;
            if let Some(room) = self.local.rooms.get(&id) {
                if room.group != group {
                    errors.push(format!("The relay changed secure conversation {id}"));
                    self.block(id)?;
                    blocked.push(id);
                }
            } else if self.local.drafts.contains_key(&id) {
                if let Err(error) = self.confirm(group) {
                    errors.push(error.to_string());
                    blocked.push(id);
                }
            } else if group.creator != self.relay.account()
                && group
                    .creation
                    .recipients
                    .iter()
                    .any(|entry| entry.account == self.relay.account())
            {
                offers.insert(id, group);
            }
        }
        self.offers = offers;
        for id in self.local.drafts.keys().copied().collect::<Vec<_>>() {
            if !blocked.contains(&id) {
                if let Err(error) = self.publish(id) {
                    errors.push(error.to_string());
                }
            }
        }
        self.sync_live_rooms(&blocked, publication.as_ref(), &mut errors);
        Ok(errors)
    }

    fn sync_live_rooms(
        &mut self,
        blocked: &[Uuid],
        publication: Option<&PublicDevice>,
        errors: &mut Vec<String>,
    ) {
        for id in self.local.rooms.keys().copied().collect::<Vec<_>>() {
            if blocked.contains(&id) || self.local.rooms[&id].blocked {
                continue;
            }
            let sync = self.sync_room(id).and_then(|()| {
                if let Some(publication) = publication {
                    self.maybe_add_device(id, publication)?;
                }
                Ok(())
            });
            if let Err(error) = sync {
                errors.push(format!(
                    "{} · {error}",
                    self.room_name(&self.local.rooms[&id].group)
                ));
            }
        }
    }

    fn sync_room(&mut self, id: Uuid) -> Result<()> {
        self.pull(id)?;
        self.sync_pending_addition(id)?;
        if self.local.rooms[&id].pending_addition.is_some() {
            return Ok(());
        }
        let group = self.local.rooms[&id].group.clone();
        let unsent = self.local.rooms[&id]
            .pending
            .iter()
            .filter(|item| item.sequence.is_none())
            .cloned()
            .collect::<Vec<_>>();
        if !unsent.is_empty() {
            self.check_directories(self.accounts(&group).collect::<Vec<_>>())?;
        }
        for item in unsent {
            if let (Content::File(file), Some(upload)) = (&item.content, &item.upload) {
                self.relay.upload_file(id, file.id, &upload.0)?;
            }
            let frame = item.frame;
            let event = match self.relay.send(id, &frame) {
                Ok(event) => event,
                Err(error) => return self.reconcile_send(id, error),
            };
            if event.sender != self.relay.account()
                || event.frame != frame
                || event.sequence <= self.local.rooms[&id].cursor
            {
                self.block(id)?;
                return Err(anyhow!(
                    "The relay returned an inconsistent delivery result"
                ));
            }
            self.change(|local, _| {
                let pending = local
                    .rooms
                    .get_mut(&id)
                    .and_then(|room| {
                        room.pending
                            .iter_mut()
                            .find(|item| item.frame.id == frame.id)
                    })
                    .context("Missing queued message")?;
                pending.sequence = Some(event.sequence);
                pending.upload = None;
                Ok(())
            })?;
        }
        self.pull(id)
    }

    fn reconcile_send(&mut self, id: Uuid, error: anyhow::Error) -> Result<()> {
        let previous = self.local.rooms[&id].cursor;
        self.pull(id)?;
        if self.local.rooms[&id].cursor == previous {
            return Err(error);
        }
        Ok(())
    }

    fn pull(&mut self, id: Uuid) -> Result<()> {
        loop {
            let events = self.relay.read(id, self.local.rooms[&id].cursor)?;
            ensure!(
                events.len() <= EVENT_PAGE,
                "The relay exceeded the MLS event page size"
            );
            let final_page = events.len() < EVENT_PAGE;
            for event in events {
                if let Err(error) = self.apply_event(id, event) {
                    self.block(id)?;
                    return Err(error);
                }
            }
            if final_page {
                return Ok(());
            }
        }
    }

    fn block(&mut self, id: Uuid) -> Result<()> {
        if self.local.rooms.get(&id).is_some_and(|room| !room.blocked) {
            self.change(|local, _| {
                local
                    .rooms
                    .get_mut(&id)
                    .context("Missing MLS group")?
                    .blocked = true;
                Ok(())
            })?;
        }
        Ok(())
    }

    fn apply_event(&mut self, id: Uuid, event: Event) -> Result<()> {
        self.change(|local, provider| {
            let room = local.rooms.get_mut(&id).context("Missing MLS group")?;
            ensure!(
                room.cursor.checked_add(1) == Some(event.sequence),
                "There is a gap or replay in the MLS journal"
            );
            ensure!(
                event.frame.epoch == room.epoch
                    && !room.messages.iter().any(|entry| entry.id == event.frame.id),
                "The relay supplied a duplicate frame or unexpected MLS epoch"
            );
            let own_echo = event.sender == local.identity.directory.account
                && (event.frame.device == Some(local.identity.directory.device)
                    || (event.frame.device.is_none()
                        && local.identity.is_primary()
                        && room.epoch == EPOCH));
            if event.frame.addition.is_some() {
                device_admission::apply_addition(room, &local.identity, provider, event, own_echo)?;
                return Ok(());
            }
            if room.pending_addition.take().is_some() {
                protocol::devices::discard(provider, id)?;
            }
            let content = if own_echo {
                let position = room
                    .pending
                    .iter()
                    .position(|item| item.frame.id == event.frame.id)
                    .context("Unknown local MLS frame")?;
                let pending = &room.pending[position];
                ensure!(
                    pending.frame == event.frame
                        && pending.sequence.is_none_or(|seq| seq == event.sequence),
                    "The relay did not echo the original local ciphertext"
                );
                room.pending.remove(position).content
            } else {
                ensure!(
                    room.group.creator == event.sender
                        || room
                            .group
                            .creation
                            .recipients
                            .iter()
                            .any(|peer| peer.account == event.sender),
                    "The relay attributed a frame to an account outside this conversation"
                );
                let bytes = zeroize::Zeroizing::new(protocol::decrypt(
                    provider,
                    id,
                    &event.frame,
                    event.sender,
                )?);
                let content = ciborium::from_reader(bytes.as_slice())
                    .context("Unsupported MLS message body")?;
                match &content {
                    Content::Text(text) => ensure!(
                        !text.trim().is_empty() && text.len() <= MAX_PLAINTEXT_BYTES,
                        "Invalid decrypted MLS text length"
                    ),
                    Content::File(manifest) => manifest.validate()?,
                }
                content
            };
            room.messages
                .push(ChatMessage::new(event.frame.id, event.sender, content));
            room.cursor = event.sequence;
            Ok(())
        })
    }

    fn replenish(&mut self) -> Result<()> {
        if self.local.package_upload.is_empty() && self.relay.package_count()? < 3 {
            self.change(|local, provider| {
                for _ in 0..PACKAGE_BATCH {
                    local
                        .package_upload
                        .push(protocol::make_package(provider, &local.identity)?);
                }
                Ok(())
            })?;
        }
        if !self.local.package_upload.is_empty() {
            self.relay.upload_packages(&self.local.package_upload)?;
            self.change(|local, _| {
                local.package_upload.clear();
                Ok(())
            })?;
        }
        Ok(())
    }

    fn accounts<'a>(&self, group: &'a Group) -> impl Iterator<Item = Uuid> + use<'a> {
        std::iter::once(group.creator)
            .chain(group.creation.recipients.iter().map(|entry| entry.account))
    }

    fn check_directories(
        &mut self,
        accounts: impl IntoIterator<Item = Uuid>,
    ) -> Result<BTreeMap<Uuid, Directory>> {
        accounts
            .into_iter()
            .map(|account| {
                let expected = if account == self.relay.account() {
                    self.own_directory()?
                } else {
                    &self
                        .local
                        .contacts
                        .get(&account)
                        .context("Verify every participant before continuing")?
                        .directory
                }
                .clone();
                let offered = self.relay.directory(account)?;
                ensure!(
                    expected == offered,
                    "The relay changed a verified device. The conversation is locked"
                );
                Ok((account, offered))
            })
            .collect()
    }

    fn room_name(&self, group: &Group) -> String {
        self.accounts(group)
            .filter(|account| *account != self.relay.account())
            .map(|account| {
                self.local
                    .contacts
                    .get(&account)
                    .map_or_else(|| account.to_string(), |contact| contact.name.clone())
            })
            .collect::<Vec<_>>()
            .join(", ")
    }

    pub fn view(&self) -> Result<View> {
        let account = self.relay.account();
        let mut contacts = self
            .local
            .contacts
            .iter()
            .map(|(&id, contact)| (id, contact.name.clone()))
            .collect::<Vec<_>>();
        contacts.sort_unstable_by(|a, b| a.1.cmp(&b.1));
        let conversations = self
            .local
            .rooms
            .values()
            .map(|room| Conversation {
                id: room.group.creation.group,
                name: self.room_name(&room.group),
                history: room.messages.clone(),
                queued: room
                    .pending
                    .iter()
                    .map(|item| ChatMessage::new(item.frame.id, account, item.content.clone()))
                    .collect(),
                blocked: room.blocked,
            })
            .collect();
        let invitations = self
            .offers
            .values()
            .map(|group| Invitation {
                id: group.creation.group,
                name: self.room_name(group),
                verified: self
                    .accounts(group)
                    .all(|member| member == account || self.local.contacts.contains_key(&member)),
            })
            .collect();
        Ok(View {
            account,
            username: self.relay.username().into(),
            code: self.safety_code()?,
            contacts,
            pending_conversations: self.local.drafts.len(),
            conversations,
            invitations,
            pairing: self.pairing_view()?,
        })
    }

    fn change<T>(
        &mut self,
        operation: impl FnOnce(&mut Settings, &OpenMlsRustCrypto) -> Result<T>,
    ) -> Result<T> {
        let previous = snapshot(&self.provider)?;
        let mut local = self.local.clone();
        let changed = operation(&mut local, &self.provider).and_then(|result| {
            self.vault.write(&Checkpoint {
                settings: local.clone(),
                mls: snapshot(&self.provider)?,
            })?;
            Ok(result)
        });
        match changed {
            Ok(result) => {
                self.local = local;
                Ok(result)
            }
            Err(error) => {
                restore(&self.provider, previous)?;
                Err(error)
            }
        }
    }
}

fn new_room(group: Group) -> Room {
    Room {
        group,
        cursor: 0,
        messages: vec![],
        pending: vec![],
        blocked: false,
        epoch: EPOCH,
        admitted: BTreeMap::new(),
        pending_addition: None,
        reserved_addition: None,
    }
}

fn initial_epoch() -> i64 {
    EPOCH
}

fn encrypt_content(
    provider: &OpenMlsRustCrypto,
    identity: &Identity,
    group: Uuid,
    frame: Uuid,
    content: &Content,
) -> Result<Frame> {
    let payload = zeroize::Zeroizing::new(protocol::cbor(content)?);
    protocol::encrypt(provider, identity, group, frame, &payload)
}

fn snapshot(provider: &OpenMlsRustCrypto) -> Result<ProviderState> {
    provider
        .storage()
        .values
        .read()
        .map(|state| state.clone())
        .map_err(|_| anyhow!("MLS storage unavailable"))
}

fn restore(provider: &OpenMlsRustCrypto, snapshot: ProviderState) -> Result<()> {
    *provider
        .storage()
        .values
        .write()
        .map_err(|_| anyhow!("MLS storage unavailable"))? = snapshot;
    Ok(())
}
