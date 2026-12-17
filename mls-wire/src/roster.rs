use anyhow::{anyhow, ensure, Context, Result};
use coset::{iana, CborSerializable, CoseSign1, CoseSign1Builder, Header, HeaderBuilder};
use ed25519_dalek::{Signature, VerifyingKey};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use sha2::{Digest, Sha256};
use uuid::Uuid;

use crate::{Binary, Directory, Frame, PublicDevice, MAX_ROSTER_BYTES};

pub const GENESIS_CONTEXT: &[u8] = b"Diffract/MLS/v1/roster";
pub const ADDITIONAL_CONTEXT: &[u8] = b"Diffract/MLS/v1/public-roster";
const ADMISSION_CONTEXT: &[u8] = b"Diffract/MLS/v1/device-admission";

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Primary(pub u8, pub Uuid, pub Uuid, pub [u8; 32], pub [u8; 32]);

impl Primary {
    pub fn account(&self) -> Uuid {
        self.1
    }
    pub fn device(&self) -> Uuid {
        self.2
    }
    pub fn anchor(&self) -> [u8; 32] {
        self.3
    }
    pub fn device_key(&self) -> [u8; 32] {
        self.4
    }
}

fn header() -> Header {
    HeaderBuilder::new()
        .algorithm(iana::Algorithm::Ed25519)
        .build()
}

pub fn encode(statement: &impl Serialize) -> Result<Vec<u8>> {
    let mut bytes = vec![];
    ciborium::into_writer(statement, &mut bytes)?;
    Ok(bytes)
}

pub fn sign(
    statement: &impl Serialize,
    context: &[u8],
    signing: impl FnOnce(&[u8]) -> Result<Vec<u8>>,
) -> Result<Binary> {
    let message = CoseSign1Builder::new()
        .protected(header())
        .payload(encode(statement)?)
        .try_create_signature(context, signing)?
        .build();
    Ok(Binary(message.to_vec().map_err(|error| {
        anyhow!("Encode COSE signature: {error:?}")
    })?))
}

pub fn parse(bytes: &Binary) -> Result<CoseSign1> {
    let message = CoseSign1::from_slice(&bytes.0)
        .map_err(|error| anyhow!("Read COSE signature: {error:?}"))?;
    ensure!(
        message.protected.header == header() && message.unprotected.is_empty(),
        "Unexpected COSE headers"
    );
    Ok(message)
}

pub fn verify(message: &CoseSign1, context: &[u8], key: &[u8; 32]) -> Result<()> {
    let key = VerifyingKey::from_bytes(key)?;
    message
        .verify_signature(context, |signature, bytes| {
            key.verify_strict(bytes, &Signature::from_slice(signature)?)
        })
        .context("Invalid MLS authentication signature")
}

pub fn statement<T: Serialize + DeserializeOwned>(message: &CoseSign1) -> Result<T> {
    let bytes = message
        .payload
        .as_deref()
        .context("Missing signed MLS statement")?;
    let value = ciborium::from_reader(bytes)?;
    ensure!(
        encode(&value)? == bytes,
        "Noncanonical MLS authentication data"
    );
    Ok(value)
}

pub fn primary(directory: &Directory) -> Result<Primary> {
    ensure!(
        directory.roster.0.len() <= MAX_ROSTER_BYTES,
        "Oversized MLS roster"
    );
    let message = parse(&directory.roster)?;
    let roster: Primary = statement(&message)?;
    ensure!(
        roster.0 == 1
            && roster.account() == directory.account
            && roster.device() == directory.device
            && !directory.device.is_nil(),
        "MLS roster does not match the requested account and device"
    );
    verify(&message, GENESIS_CONTEXT, &roster.anchor())?;
    Ok(roster)
}

#[derive(PartialEq, Eq, Serialize, Deserialize)]
struct Revision(u8, Uuid, [u8; 32], Uuid, [u8; 32]);

fn revision(directory: &Directory, device: Uuid, key: [u8; 32]) -> Revision {
    Revision(
        2,
        directory.account,
        Sha256::digest(&directory.roster.0).into(),
        device,
        key,
    )
}

pub fn issue(
    directory: &Directory,
    device: Uuid,
    key: [u8; 32],
    signing: impl FnOnce(&[u8]) -> Result<Vec<u8>>,
) -> Result<PublicDevice> {
    let proof = sign(
        &revision(directory, device, key),
        ADDITIONAL_CONTEXT,
        signing,
    )?;
    let device = PublicDevice { device, key, proof };
    additional(directory, &device)?;
    Ok(device)
}

pub fn additional(directory: &Directory, publication: &PublicDevice) -> Result<Primary> {
    let primary = primary(directory)?;
    ensure!(
        publication.proof.0.len() <= MAX_ROSTER_BYTES
            && !publication.device.is_nil()
            && publication.device != primary.device()
            && publication.key != primary.device_key()
            && !VerifyingKey::from_bytes(&publication.key)?.is_weak(),
        "Invalid additional MLS device"
    );
    let message = parse(&publication.proof)?;
    verify(&message, ADDITIONAL_CONTEXT, &primary.anchor())?;
    ensure!(
        statement::<Revision>(&message)?
            == revision(directory, publication.device, publication.key),
        "The signed device roster does not match the published device"
    );
    Ok(Primary(
        1,
        directory.account,
        publication.device,
        primary.anchor(),
        publication.key,
    ))
}

fn digest(bytes: &[u8]) -> [u8; 32] {
    Sha256::digest(bytes).into()
}

pub fn admission_aad(group: Uuid, account: Uuid, frame: &Frame) -> Result<[u8; 32]> {
    let addition = frame
        .addition
        .as_ref()
        .context("Missing device admission")?;
    let directories = addition
        .directories
        .iter()
        .map(|directory| {
            (
                directory.account,
                directory.device,
                digest(&directory.roster.0),
            )
        })
        .collect::<Vec<_>>();
    let additional = addition
        .additional_devices
        .iter()
        .map(|(account, publication)| {
            (
                *account,
                publication.device,
                publication.key,
                digest(&publication.proof.0),
            )
        })
        .collect::<Vec<_>>();
    Ok(digest(&encode(&(
        1u8,
        group,
        frame.id,
        frame.epoch,
        addition.after,
        account,
        frame.device,
        addition.target,
        addition.reservation,
        digest(&addition.package.0),
        directories,
        additional,
    ))?))
}

#[derive(Serialize, Deserialize)]
struct DeviceAdmission([u8; 32], [u8; 32], [u8; 32], [u8; 32]);

pub fn sign_admission(
    group: Uuid,
    account: Uuid,
    frame: &Frame,
    transcript: [u8; 32],
    signing: impl FnOnce(&[u8]) -> Result<Vec<u8>>,
) -> Result<Binary> {
    let addition = frame
        .addition
        .as_ref()
        .context("Missing device admission")?;
    let claim = DeviceAdmission(
        admission_aad(group, account, frame)?,
        digest(&frame.ciphertext.0),
        digest(&addition.welcome.0),
        transcript,
    );
    sign(&claim, ADMISSION_CONTEXT, signing)
}

pub fn verify_admission(
    directory: &Directory,
    group: Uuid,
    account: Uuid,
    frame: &Frame,
) -> Result<([u8; 32], [u8; 32])> {
    let signer = primary(directory)?;
    ensure!(
        signer.account() == account && Some(signer.device()) == frame.device,
        "Device admission must come from the managing device"
    );
    let addition = frame
        .addition
        .as_ref()
        .context("Missing device admission")?;
    let message = parse(&addition.admission)?;
    verify(&message, ADMISSION_CONTEXT, &signer.device_key())?;
    let DeviceAdmission(aad, commit, welcome, transcript) = statement(&message)?;
    ensure!(
        aad == admission_aad(group, account, frame)?
            && commit == digest(&frame.ciphertext.0)
            && welcome == digest(&addition.welcome.0),
        "Device admission binding mismatch"
    );
    Ok((aad, transcript))
}
