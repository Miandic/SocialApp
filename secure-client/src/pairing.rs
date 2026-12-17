use std::time::{SystemTime, UNIX_EPOCH};

use anyhow::{anyhow, ensure, Context, Result};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use chacha20poly1305::{
    aead::{Aead, KeyInit, Payload},
    XChaCha20Poly1305, XNonce,
};
use diffract_mls_wire::{Binary, Directory, MAX_PAIRING_PACKET, PAIRING_TTL_SECONDS};
use ed25519_dalek::VerifyingKey;
use hkdf::Hkdf;
use rand::{rngs::OsRng, RngCore};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use sha2::Sha256;
use uuid::Uuid;
use zeroize::{Zeroize, Zeroizing};

use crate::protocol::{canonical, cbor, hash, parse, roster, sign, verify, Identity};

const PREFIX: &str = "diffract-pair-v1.";
const SESSION_CONTEXT: &str = "Diffract/MLS/v1/pairing";
const PROOF_CONTEXT: &[u8] = b"Diffract/MLS/v1/pairing-proof";
const ROSTER_CONTEXT: &[u8] = b"Diffract/MLS/v1/roster-revision";
const CLOCK_SKEW_SECONDS: u64 = 60;
const NONCE_BYTES: usize = 24;

#[derive(Clone, Serialize, Deserialize)]
pub(crate) struct Code {
    account: Uuid,
    pub session: Uuid,
    origin: String,
    anchor_code: [u8; 32],
    expires: u64,
    secret: [u8; 32],
}

impl Drop for Code {
    fn drop(&mut self) {
        self.secret.zeroize();
    }
}

impl Code {
    pub fn new(origin: &str, identity: &Identity) -> Result<Self> {
        let primary = roster(&identity.directory)?;
        let mut secret = Zeroizing::new([0; 32]);
        OsRng.fill_bytes(secret.as_mut());
        Ok(Self {
            account: primary.account(),
            session: Uuid::new_v4(),
            origin: origin.into(),
            anchor_code: primary.fingerprint(),
            expires: now()? + PAIRING_TTL_SECONDS,
            secret: *secret,
        })
    }

    pub fn encode(&self) -> Result<Zeroizing<String>> {
        let bytes = Zeroizing::new(cbor(self)?);
        let mut code = Zeroizing::new(String::from(PREFIX));
        URL_SAFE_NO_PAD.encode_string(bytes.as_slice(), &mut code);
        Ok(code)
    }

    pub fn decode(text: &str, origin: &str, account: Uuid) -> Result<Self> {
        let body = text
            .trim()
            .strip_prefix(PREFIX)
            .context("Invalid pairing code format")?;
        ensure!(body.len() <= 2048, "Pairing code is too long");
        let bytes = Zeroizing::new(URL_SAFE_NO_PAD.decode(body)?);
        let code: Self = canonical(bytes.as_slice())?;
        ensure!(
            code.account == account && code.origin == origin && !code.session.is_nil(),
            "The pairing code belongs to a different account or server"
        );
        let current = now()?;
        ensure!(
            !code.expired()? && code.expires <= current + PAIRING_TTL_SECONDS + CLOCK_SKEW_SECONDS,
            "Pairing code expired or device clocks disagree"
        );
        Ok(code)
    }

    pub fn expired(&self) -> Result<bool> {
        Ok(now()? >= self.expires)
    }

    fn context(&self) -> Result<[u8; 32]> {
        Ok(hash(&cbor(&(
            SESSION_CONTEXT,
            self.account,
            self.session,
            &self.origin,
            self.anchor_code,
            self.expires,
        ))?))
    }

    fn key(&self, step: Step, context: &[u8; 32]) -> Result<Zeroizing<[u8; 32]>> {
        let mut key = Zeroizing::new([0; 32]);
        Hkdf::<Sha256>::new(Some(context), &self.secret)
            .expand(step.info(), key.as_mut())
            .map_err(|_| anyhow!("Derive device pairing key"))?;
        Ok(key)
    }

    pub fn seal(&self, step: Step, value: &impl Serialize) -> Result<Binary> {
        let context = self.context()?;
        let key = self.key(step, &context)?;
        let mut nonce = [0; NONCE_BYTES];
        OsRng.fill_bytes(&mut nonce);
        let payload = Zeroizing::new(cbor(value)?);
        let bytes = XChaCha20Poly1305::new((&*key).into())
            .encrypt(
                XNonce::from_slice(&nonce),
                Payload {
                    msg: &payload,
                    aad: &context,
                },
            )
            .map_err(|_| anyhow!("Encrypt device pairing packet"))?;
        ensure!(
            nonce.len() + bytes.len() <= MAX_PAIRING_PACKET,
            "Oversized pairing packet"
        );
        Ok(Binary([nonce.as_slice(), &bytes].concat()))
    }

    pub fn open<T: Serialize + DeserializeOwned>(&self, step: Step, packet: &Binary) -> Result<T> {
        ensure!(
            (NONCE_BYTES + 16..=MAX_PAIRING_PACKET).contains(&packet.0.len()),
            "Invalid pairing packet length"
        );
        let context = self.context()?;
        let key = self.key(step, &context)?;
        let (nonce, bytes) = packet.0.split_at(NONCE_BYTES);
        let payload = Zeroizing::new(
            XChaCha20Poly1305::new((&*key).into())
                .decrypt(
                    XNonce::from_slice(nonce),
                    Payload {
                        msg: bytes,
                        aad: &context,
                    },
                )
                .map_err(|_| anyhow!("Could not authenticate device pairing packet"))?,
        );
        canonical(payload.as_slice())
    }
}

fn now() -> Result<u64> {
    Ok(SystemTime::now().duration_since(UNIX_EPOCH)?.as_secs())
}

#[derive(Clone, Copy)]
pub(crate) enum Step {
    Request,
    Approval,
}

impl Step {
    fn info(self) -> &'static [u8] {
        match self {
            Self::Request => b"additional device to managing device",
            Self::Approval => b"managing device to additional device",
        }
    }
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct Device(Uuid, [u8; 32], String);

impl Device {
    pub fn candidate(identity: &Identity, name: &str) -> Result<Self> {
        let device = Self(
            identity.directory.device,
            identity.device_key(),
            name.trim().into(),
        );
        device.validate()?;
        Ok(device)
    }

    fn validate(&self) -> Result<()> {
        ensure!(
            !self.0.is_nil()
                && !VerifyingKey::from_bytes(&self.1)?.is_weak()
                && !self.2.is_empty()
                && self.2.len() <= 64
                && self.2.chars().all(|ch| !ch.is_control()
                    && !matches!(ch, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')),
            "Invalid device name or key"
        );
        Ok(())
    }

    pub fn name(&self) -> &str {
        &self.2
    }

    pub(crate) fn id(&self) -> Uuid {
        self.0
    }

    pub(crate) fn key(&self) -> [u8; 32] {
        self.1
    }

    pub fn fingerprint(&self) -> String {
        hex::encode(&hash(&self.1)[..8])
    }
}

pub(crate) fn make_request(code: &Code, identity: &Identity, device: &Device) -> Result<Binary> {
    let proof = sign(&(code.context()?, device), PROOF_CONTEXT, |bytes| {
        identity.sign_device(bytes)
    })?;
    code.seal(Step::Request, &proof)
}

pub(crate) fn read_request(code: &Code, packet: &Binary) -> Result<Device> {
    let proof: Binary = code.open(Step::Request, packet)?;
    let message = parse(&proof)?;
    let (context, device): ([u8; 32], Device) =
        canonical(message.payload.as_deref().context("Missing device proof")?)?;
    ensure!(
        context == code.context()?,
        "Device proof belongs to a different session"
    );
    device.validate()?;
    verify(&message, PROOF_CONTEXT, &device.1)?;
    Ok(device)
}

// The signed revision references the immutable roster used by existing conversations.
#[derive(Serialize, Deserialize)]
struct Revision(u8, Uuid, [u8; 32], [u8; 32], Uuid, [u8; 32], Device);

#[derive(Clone, Serialize, Deserialize)]
pub(crate) struct Authorization {
    pub primary: Directory,
    roster: Binary,
}

impl Authorization {
    pub fn issue(identity: &Identity, device: Device) -> Result<Self> {
        let primary = roster(&identity.directory)?;
        let revision = Revision(
            2,
            primary.account(),
            hash(&identity.directory.roster.0),
            primary.anchor(),
            primary.device(),
            primary.device_key(),
            device,
        );
        let authorization = Self {
            primary: identity.directory.clone(),
            roster: sign(&revision, ROSTER_CONTEXT, |bytes| {
                identity.sign_roster(bytes)
            })?,
        };
        authorization.device()?;
        Ok(authorization)
    }

    pub fn device(&self) -> Result<Device> {
        let primary = roster(&self.primary)?;
        let message = parse(&self.roster)?;
        verify(&message, ROSTER_CONTEXT, &primary.anchor())?;
        let Revision(version, account, previous, anchor, manager, key, device) = canonical(
            message
                .payload
                .as_deref()
                .context("Missing signed device roster")?,
        )?;
        ensure!(
            version == 2
                && account == primary.account()
                && previous == hash(&self.primary.roster.0)
                && anchor == primary.anchor()
                && manager == primary.device()
                && key == primary.device_key()
                && device.0 != manager
                && device.1 != key,
            "Invalid device roster revision"
        );
        device.validate()?;
        Ok(device)
    }
}

pub(crate) fn make_approval(
    code: &Code,
    request: &Binary,
    approval: &Authorization,
) -> Result<Binary> {
    code.seal(Step::Approval, &(hash(&request.0), approval))
}

pub(crate) fn read_approval(
    code: &Code,
    request: &Binary,
    device: &Device,
    packet: &Binary,
) -> Result<Authorization> {
    let (request_hash, authorization): ([u8; 32], Authorization) =
        code.open(Step::Approval, packet)?;
    let primary = roster(&authorization.primary)?;
    ensure!(
        request_hash == hash(&request.0)
            && primary.account() == code.account
            && primary.fingerprint() == code.anchor_code
            && authorization.device()? == *device,
        "Approval does not match the confirmed account and device"
    );
    Ok(authorization)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pairing_binds_the_account_session_direction_and_exact_device() -> Result<()> {
        let account = Uuid::new_v4();
        let manager = Identity::new(account)?;
        let additional = Identity::additional(account);
        let device = Device::candidate(&additional, "Ноутбук")?;
        let origin = "https://example.test";
        let code = Code::new(origin, &manager)?;
        let text = code.encode()?;
        assert!(Code::decode(&text, origin, Uuid::new_v4()).is_err());
        assert!(Code::decode(&text, "https://other.example.test", account).is_err());
        let code = Code::decode(&text, origin, account)?;
        let request = make_request(&code, &additional, &device)?;
        assert!(!request
            .0
            .windows(device.name().len())
            .any(|part| part == device.name().as_bytes()));
        assert!(read_request(&code, &request).is_ok());
        assert!(code.open::<Binary>(Step::Approval, &request).is_err());
        let mut previous_session = code.clone();
        previous_session.session = Uuid::new_v4();
        assert!(read_request(&previous_session, &request).is_err());
        let mut damaged = request.clone();
        damaged.0[NONCE_BYTES] ^= 1;
        assert!(read_request(&code, &damaged).is_err());
        let mut expired = code.clone();
        expired.expires = now()?.saturating_sub(1);
        assert!(Code::decode(&expired.encode()?, origin, account).is_err());

        let unauthorized = Identity::additional(account);
        let forged_proof = make_request(&code, &unauthorized, &device)?;
        assert!(read_request(&code, &forged_proof).is_err());
        assert!(Authorization::issue(&additional, device.clone()).is_err());

        let authorization = Authorization::issue(&manager, device.clone())?;
        let approval = make_approval(&code, &request, &authorization)?;
        assert!(read_approval(&code, &request, &device, &approval).is_ok());
        assert!(read_approval(&code, &damaged, &device, &approval).is_err());
        let different_device = Device::candidate(&unauthorized, "Другой ноутбук")?;
        assert!(read_approval(&code, &request, &different_device, &approval).is_err());
        let different_manager = Identity::new(account)?;
        let foreign_authorization = Authorization::issue(&different_manager, device.clone())?;
        let foreign_approval = make_approval(&code, &request, &foreign_authorization)?;
        assert!(read_approval(&code, &request, &device, &foreign_approval).is_err());
        Ok(())
    }
}
