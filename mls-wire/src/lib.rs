use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use serde::{de::Error, Deserialize, Deserializer, Serialize, Serializer};
use uuid::Uuid;

pub mod roster;

pub const EPOCH: i64 = 1;
pub const MAX_MEMBERS: usize = 8;
pub const MAX_ROSTER_BYTES: usize = 2048;
pub const MAX_KEY_PACKAGE_BYTES: usize = 8192;
pub const MAX_WELCOME_BYTES: usize = 64 * 1024;
pub const MAX_APPLICATION_BYTES: usize = 32 * 1024;
pub const MAX_PLAINTEXT_BYTES: usize = 16 * 1024;
pub const MAX_FILE_BYTES: usize = 8 * 1024 * 1024;
pub const MAX_FILE_CIPHERTEXT_BYTES: usize = MAX_FILE_BYTES + 4096;
pub const PACKAGE_BATCH: usize = 8;
pub const EVENT_PAGE: usize = 100;
pub const WELCOME_PAGE: usize = 16;
pub const MAX_PAIRING_PACKET: usize = 4096;
pub const PAIRING_TTL_SECONDS: u64 = 600;

#[derive(Clone, PartialEq, Eq)]
pub struct Binary(pub Vec<u8>);

impl Serialize for Binary {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(&URL_SAFE_NO_PAD.encode(&self.0))
    }
}

impl<'de> Deserialize<'de> for Binary {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let encoded = String::deserialize(deserializer)?;
        URL_SAFE_NO_PAD
            .decode(encoded)
            .map(Self)
            .map_err(D::Error::custom)
    }
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Directory {
    pub account: Uuid,
    pub device: Uuid,
    pub roster: Binary,
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct KeyPackage {
    pub reference: Binary,
    pub message: Binary,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Reservation {
    pub request: Uuid,
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Recipient {
    pub account: Uuid,
    pub package: Binary,
    pub reservation: Uuid,
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CreateGroup {
    pub group: Uuid,
    pub recipients: Vec<Recipient>,
    pub commit: Binary,
    pub welcome: Binary,
    pub admission: Binary,
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Group {
    pub creator: Uuid,
    pub creation: CreateGroup,
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Frame {
    pub id: Uuid,
    pub epoch: i64,
    pub ciphertext: Binary,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub device: Option<Uuid>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub addition: Option<Addition>,
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Event {
    pub sequence: i64,
    pub sender: Uuid,
    pub frame: Frame,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PairingMailbox {
    pub request: Option<Binary>,
    pub approval: Option<Binary>,
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PublicDevice {
    pub device: Uuid,
    pub key: [u8; 32],
    pub proof: Binary,
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Addition {
    pub target: Uuid,
    pub after: i64,
    pub reservation: Uuid,
    pub package: Binary,
    pub directories: Vec<Directory>,
    pub additional_devices: Vec<(Uuid, PublicDevice)>,
    pub welcome: Binary,
    pub admission: Binary,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DeviceWelcome {
    pub group: Group,
    pub event: Event,
}
