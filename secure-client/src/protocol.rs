use std::{collections::BTreeMap, fmt::Debug};

use anyhow::{anyhow, ensure, Context, Result};
pub(crate) use diffract_mls_wire::roster::{encode as cbor, parse, sign, verify};
use diffract_mls_wire::{
    Binary, CreateGroup, Directory, Frame, Group, Recipient, EPOCH, MAX_KEY_PACKAGE_BYTES,
    MAX_MEMBERS, MAX_WELCOME_BYTES,
};
use ed25519_dalek::{Signer, SigningKey};
use openmls::prelude::tls_codec::{Deserialize as TlsDeserialize, Serialize as TlsSerialize};
use openmls::prelude::*;
use openmls_basic_credential::SignatureKeyPair;
use openmls_rust_crypto::OpenMlsRustCrypto;
use rand::rngs::OsRng;
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use sha2::{Digest, Sha256};
use uuid::Uuid;
use zeroize::Zeroize;

pub const SUITE: Ciphersuite = Ciphersuite::MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519;
const ROSTER_CONTEXT: &[u8] = diffract_mls_wire::roster::GENESIS_CONTEXT;
const INVITE_CONTEXT: &[u8] = b"Diffract/MLS/v1/admission";
const KEY_SCHEME: SignatureScheme = SignatureScheme::ED25519;

pub(crate) mod devices;

// Tuples deliberately fix the order and types of the signed CBOR fields.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Roster(u8, Uuid, Uuid, [u8; 32], [u8; 32]);

impl Roster {
    pub fn account(&self) -> Uuid {
        self.1
    }
    pub fn device(&self) -> Uuid {
        self.2
    }
    pub fn hex_code(&self) -> String {
        hex::encode(self.fingerprint())
    }
    pub(crate) fn fingerprint(&self) -> [u8; 32] {
        let mut code = Sha256::new();
        code.update(b"Diffract/MLS/v1/safety-code");
        code.update(self.1.as_bytes());
        code.update(self.3);
        code.finalize().into()
    }
    pub(crate) fn anchor(&self) -> [u8; 32] {
        self.3
    }
    pub(crate) fn device_key(&self) -> [u8; 32] {
        self.4
    }
    fn identity(&self) -> Vec<u8> {
        [
            self.1.as_bytes().as_slice(),
            self.2.as_bytes().as_slice(),
            self.3.as_slice(),
        ]
        .concat()
    }
    fn credential(&self) -> CredentialWithKey {
        CredentialWithKey {
            credential: BasicCredential::new(self.identity()).into(),
            signature_key: self.4.to_vec().into(),
        }
    }
    fn matches(&self, credential: &Credential, key: &[u8]) -> bool {
        credential.credential_type() == CredentialType::Basic
            && credential.serialized_content() == self.identity()
            && key == self.4
    }
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Identity {
    pub directory: Directory,
    root_seed: Option<[u8; 32]>,
    device_seed: [u8; 32],
}

impl Drop for Identity {
    fn drop(&mut self) {
        self.root_seed.zeroize();
        self.device_seed.zeroize();
    }
}

#[derive(PartialEq, Eq, Serialize, Deserialize)]
struct InitialMembers(u8, Uuid, Uuid, i64, Vec<(Uuid, [u8; 32])>, Vec<Recipient>);

#[derive(PartialEq, Eq, Serialize, Deserialize)]
struct Admission(InitialMembers, [u8; 32], [u8; 32], [u8; 32]);

pub fn hash(bytes: &[u8]) -> [u8; 32] {
    Sha256::digest(bytes).into()
}

pub fn mls<T, E: Debug>(result: Result<T, E>, action: &str) -> Result<T> {
    result.map_err(|error| anyhow!("{action}: {error:?}"))
}

pub(crate) fn canonical<T: Serialize + DeserializeOwned>(bytes: &[u8]) -> Result<T> {
    let value = ciborium::from_reader(bytes)?;
    ensure!(
        zeroize::Zeroizing::new(cbor(&value)?).as_slice() == bytes,
        "Noncanonical MLS authentication data"
    );
    Ok(value)
}

impl Identity {
    pub fn new(account: Uuid) -> Result<Self> {
        let root = SigningKey::generate(&mut OsRng);
        let mut identity = Self::additional(account);
        let roster = Roster(
            1,
            account,
            identity.directory.device,
            root.verifying_key().to_bytes(),
            identity.device_key(),
        );
        identity.directory.roster = sign(&roster, ROSTER_CONTEXT, |bytes| {
            Ok(root.sign(bytes).to_bytes().to_vec())
        })?;
        identity.root_seed = Some(root.to_bytes());
        Ok(identity)
    }

    pub(crate) fn additional(account: Uuid) -> Self {
        Self {
            directory: Directory {
                account,
                device: Uuid::new_v4(),
                roster: Binary(Vec::new()),
            },
            root_seed: None,
            device_seed: SigningKey::generate(&mut OsRng).to_bytes(),
        }
    }

    pub(crate) fn is_primary(&self) -> bool {
        self.root_seed.is_some()
    }

    pub(crate) fn device_key(&self) -> [u8; 32] {
        SigningKey::from_bytes(&self.device_seed)
            .verifying_key()
            .to_bytes()
    }

    pub(crate) fn sign_device(&self, bytes: &[u8]) -> Result<Vec<u8>> {
        Ok(SigningKey::from_bytes(&self.device_seed)
            .sign(bytes)
            .to_bytes()
            .to_vec())
    }

    pub(crate) fn sign_roster(&self, bytes: &[u8]) -> Result<Vec<u8>> {
        let seed = self
            .root_seed
            .as_ref()
            .context("Only the managing device can sign the device roster")?;
        Ok(SigningKey::from_bytes(seed).sign(bytes).to_bytes().to_vec())
    }

    fn signer(&self) -> SignatureKeyPair {
        let key = ed25519_dalek::SigningKey::from_bytes(&self.device_seed);
        SignatureKeyPair::from_raw(
            KEY_SCHEME,
            self.device_seed.to_vec(),
            key.verifying_key().to_bytes().to_vec(),
        )
    }
}

pub fn roster(directory: &Directory) -> Result<Roster> {
    Ok(diffract_mls_wire::roster::primary(directory)?.into())
}

impl From<diffract_mls_wire::roster::Primary> for Roster {
    fn from(value: diffract_mls_wire::roster::Primary) -> Self {
        Self(value.0, value.1, value.2, value.3, value.4)
    }
}

pub fn make_package(
    provider: &OpenMlsRustCrypto,
    identity: &Identity,
) -> Result<diffract_mls_wire::KeyPackage> {
    make_package_for(provider, identity, &roster(&identity.directory)?)
}

fn make_package_for(
    provider: &OpenMlsRustCrypto,
    identity: &Identity,
    roster: &Roster,
) -> Result<diffract_mls_wire::KeyPackage> {
    let bundle = mls(
        KeyPackage::builder()
            .key_package_lifetime(Lifetime::new(28 * 86400))
            .build(SUITE, provider, &identity.signer(), roster.credential()),
        "Create one-time MLS package",
    )?;
    let package = bundle.key_package();
    let reference = mls(package.hash_ref(provider.crypto()), "Hash MLS package")?;
    Ok(diffract_mls_wire::KeyPackage {
        reference: Binary(reference.as_slice().to_vec()),
        message: Binary(mls(
            MlsMessageOut::from(package.clone()).tls_serialize_detached(),
            "Encode MLS package",
        )?),
    })
}

pub fn checked_package(
    provider: &OpenMlsRustCrypto,
    package: &diffract_mls_wire::KeyPackage,
    directory: &Directory,
) -> Result<KeyPackage> {
    checked_package_for(provider, package, &roster(directory)?)
}

fn checked_package_for(
    provider: &OpenMlsRustCrypto,
    package: &diffract_mls_wire::KeyPackage,
    roster: &Roster,
) -> Result<KeyPackage> {
    let message = unpack(&package.message, MAX_KEY_PACKAGE_BYTES)?;
    let MlsMessageBodyIn::KeyPackage(package_in) = message.extract() else {
        return Err(anyhow!("Expected an MLS KeyPackage"));
    };
    let checked = mls(
        package_in.validate(provider.crypto(), ProtocolVersion::Mls10),
        "Validate MLS package",
    )?;
    let leaf = checked.leaf_node();
    ensure!(
        checked.ciphersuite() == SUITE
            && roster.matches(leaf.credential(), leaf.signature_key().as_slice()),
        "MLS package key does not match the verified device"
    );
    let reference = mls(checked.hash_ref(provider.crypto()), "Hash MLS package")?;
    ensure!(
        reference.as_slice() == package.reference.0,
        "MLS package reference mismatch"
    );
    Ok(checked)
}

pub fn create(
    provider: &OpenMlsRustCrypto,
    identity: &Identity,
    creation: &mut CreateGroup,
    packages: &[KeyPackage],
    members: &BTreeMap<Uuid, Directory>,
) -> Result<()> {
    let config = MlsGroupCreateConfig::builder()
        .ciphersuite(SUITE)
        .wire_format_policy(PURE_CIPHERTEXT_WIRE_FORMAT_POLICY)
        .use_ratchet_tree_extension(true)
        .build();
    let signer = identity.signer();
    let mut group = mls(
        MlsGroup::new_with_group_id(
            provider,
            &signer,
            &config,
            id(creation.group),
            roster(&identity.directory)?.credential(),
        ),
        "Create MLS group",
    )?;
    let policy = initial_members(identity.directory.account, creation, members)?;
    group.set_aad(hash(&cbor(&policy)?).to_vec());
    let (commit, welcome, _) = mls(
        group.add_members(provider, &signer, packages),
        "Prepare MLS membership",
    )?;
    creation.commit = Binary(mls(commit.tls_serialize_detached(), "Encode MLS Commit")?);
    creation.welcome = Binary(mls(welcome.tls_serialize_detached(), "Encode MLS Welcome")?);
    let transcript = group
        .pending_commit()
        .context("Missing staged MLS Commit")?
        .group_context()
        .confirmed_transcript_hash()
        .try_into()?;
    let statement = Admission(
        policy,
        hash(&creation.commit.0),
        hash(&creation.welcome.0),
        transcript,
    );
    creation.admission = sign(&statement, INVITE_CONTEXT, |bytes| {
        mls(
            openmls_traits::signatures::Signer::sign(&signer, bytes),
            "Sign MLS admission",
        )
    })?;
    // The pending epoch remains in the provider until the exact creation is echoed by delivery.
    Ok(())
}

fn initial_members(
    creator: Uuid,
    value: &CreateGroup,
    members: &BTreeMap<Uuid, Directory>,
) -> Result<InitialMembers> {
    let mut accounts = vec![creator];
    accounts.extend(value.recipients.iter().map(|member| member.account));
    accounts.sort_unstable();
    ensure!(
        accounts.len() >= 2
            && accounts.len() <= MAX_MEMBERS
            && accounts.windows(2).all(|pair| pair[0] != pair[1]),
        "Invalid MLS member list"
    );
    let members = accounts
        .into_iter()
        .map(|account| {
            let directory = members
                .get(&account)
                .context("Verify every member before joining this conversation")?;
            Ok((account, hash(&directory.roster.0)))
        })
        .collect::<Result<_>>()?;
    Ok(InitialMembers(
        1,
        value.group,
        creator,
        EPOCH,
        members,
        value.recipients.clone(),
    ))
}

fn check_admission(group: &Group, members: &BTreeMap<Uuid, Directory>) -> Result<[u8; 32]> {
    let creator = roster(
        members
            .get(&group.creator)
            .context("Verify the sender of the invitation first")?,
    )?;
    ensure!(
        group.creation.admission.0.len() <= MAX_KEY_PACKAGE_BYTES,
        "Oversized signed MLS invitation"
    );
    let message = parse(&group.creation.admission)?;
    let signed: Admission = canonical(
        message
            .payload
            .as_deref()
            .context("Missing MLS invitation")?,
    )?;
    verify(&message, INVITE_CONTEXT, &creator.4)?;
    ensure!(
        signed.0 == initial_members(group.creator, &group.creation, members)?
            && signed.1 == hash(&group.creation.commit.0)
            && signed.2 == hash(&group.creation.welcome.0),
        "MLS invitation binding mismatch"
    );
    let MlsMessageBodyIn::PrivateMessage(commit) =
        unpack(&group.creation.commit, MAX_WELCOME_BYTES)?.extract()
    else {
        return Err(anyhow!("Invalid initial MLS Commit"));
    };
    ensure!(
        commit.content_type() == ContentType::Commit
            && commit.group_id().as_slice() == group.creation.group.as_bytes()
            && commit.epoch().as_u64() == 0
            && commit.aad() == hash(&cbor(&signed.0)?),
        "Unexpected initial MLS Commit"
    );
    Ok(signed.3)
}

pub fn accept(
    provider: &OpenMlsRustCrypto,
    identity: &Identity,
    offer: &Group,
    members: &BTreeMap<Uuid, Directory>,
) -> Result<()> {
    let transcript = check_admission(offer, members)?;
    let creator = roster(
        members
            .get(&offer.creator)
            .context("Unknown inviting device")?,
    )?;
    let recipient = offer
        .creation
        .recipients
        .iter()
        .find(|peer| peer.account == identity.directory.account)
        .context("This invitation is for another account")?;
    let staged = stage_welcome(provider, &offer.creation.welcome, &recipient.package)?;
    ensure!(
        staged.group_context().confirmed_transcript_hash() == transcript,
        "MLS Welcome transcript mismatch"
    );
    let inviter = mls(staged.welcome_sender(), "Find verified Welcome sender")?;
    ensure!(
        creator.matches(inviter.credential(), inviter.signature_key().as_slice()),
        "MLS Welcome signer mismatch"
    );
    verify_members(staged.members(), offer, members)?;
    let group = mls(staged.into_group(provider), "Apply MLS Welcome")?;
    check_group(&group, offer, members)
}

fn stage_welcome(
    provider: &OpenMlsRustCrypto,
    bytes: &Binary,
    package: &Binary,
) -> Result<StagedWelcome> {
    let MlsMessageBodyIn::Welcome(welcome) = unpack(bytes, MAX_WELCOME_BYTES)?.extract() else {
        return Err(anyhow!("Expected an MLS Welcome"));
    };
    let config = MlsGroupJoinConfig::builder()
        .wire_format_policy(PURE_CIPHERTEXT_WIRE_FORMAT_POLICY)
        .use_ratchet_tree_extension(true)
        .build();
    let processed = mls(
        ProcessedWelcome::new_from_welcome(provider, &config, welcome),
        "Process MLS Welcome",
    )?;
    let reference = mls(
        processed
            .own_key_package()
            .context("Missing local MLS package")?
            .hash_ref(provider.crypto()),
        "Hash own MLS package",
    )?;
    ensure!(
        reference.as_slice() == package.0,
        "MLS Welcome used a different local package"
    );
    mls(
        processed.into_staged_welcome(provider, None),
        "Stage MLS Welcome",
    )
}

pub fn confirm(
    provider: &OpenMlsRustCrypto,
    offer: &Group,
    members: &BTreeMap<Uuid, Directory>,
) -> Result<()> {
    let transcript = check_admission(offer, members)?;
    let mut group = load(provider, offer.creation.group)?;
    ensure!(
        group
            .pending_commit()
            .context("Missing staged MLS Commit")?
            .group_context()
            .confirmed_transcript_hash()
            == transcript,
        "Unexpected staged MLS transcript"
    );
    mls(
        group.merge_pending_commit(provider),
        "Commit MLS group creation",
    )?;
    check_group(&group, offer, members)
}

pub fn discard_pending(provider: &OpenMlsRustCrypto, group: Uuid) -> Result<()> {
    let mut group = load(provider, group)?;
    ensure!(
        group.pending_commit().is_some(),
        "Missing pending MLS creation"
    );
    mls(
        group.delete(provider.storage()),
        "Discard pending MLS creation",
    )
}

fn check_group(group: &MlsGroup, offer: &Group, members: &BTreeMap<Uuid, Directory>) -> Result<()> {
    ensure!(
        group.group_id().as_slice() == offer.creation.group.as_bytes()
            && group.epoch().as_u64() == EPOCH as u64
            && group.ciphersuite() == SUITE,
        "Unexpected MLS group state after membership change"
    );
    verify_members(group.members(), offer, members)
}

fn verify_members(
    actual: impl Iterator<Item = Member>,
    offer: &Group,
    directories: &BTreeMap<Uuid, Directory>,
) -> Result<()> {
    let accounts = std::iter::once(offer.creator).chain(
        offer
            .creation
            .recipients
            .iter()
            .map(|member| member.account),
    );
    let mut expected = accounts
        .map(|account| roster(directories.get(&account).context("Unknown MLS member")?))
        .collect::<Result<Vec<_>>>()?;
    for member in actual {
        let index = expected
            .iter()
            .position(|roster| roster.matches(&member.credential, &member.signature_key))
            .context("The MLS tree contains an unapproved or duplicate device")?;
        expected.swap_remove(index);
    }
    ensure!(
        expected.is_empty(),
        "An approved device is missing from the MLS tree"
    );
    Ok(())
}

pub fn encrypt(
    provider: &OpenMlsRustCrypto,
    identity: &Identity,
    group: Uuid,
    frame: Uuid,
    plaintext: &[u8],
) -> Result<Frame> {
    let mut state = load(provider, group)?;
    let epoch = i64::try_from(state.epoch().as_u64())?;
    ensure!(epoch >= EPOCH, "MLS group is awaiting confirmation");
    state.set_aad(aad(group, frame));
    let message = mls(
        state.create_message(provider, &identity.signer(), plaintext),
        "Encrypt MLS message",
    )?;
    Ok(Frame {
        id: frame,
        epoch,
        ciphertext: Binary(mls(message.tls_serialize_detached(), "Encode MLS message")?),
        device: Some(identity.directory.device),
        addition: None,
    })
}

pub fn decrypt(
    provider: &OpenMlsRustCrypto,
    group: Uuid,
    frame: &Frame,
    sender: Uuid,
) -> Result<Vec<u8>> {
    let message = unpack(&frame.ciphertext, diffract_mls_wire::MAX_APPLICATION_BYTES)?
        .try_into_protocol_message()
        .map_err(|_| anyhow!("Invalid MLS application packet"))?;
    ensure!(
        message.wire_format() == WireFormat::PrivateMessage
            && message.content_type() == ContentType::Application
            && i64::try_from(message.epoch().as_u64())? == frame.epoch
            && message.group_id().as_slice() == group.as_bytes(),
        "Unexpected MLS packet context"
    );
    let mut state = load(provider, group)?;
    ensure!(
        i64::try_from(state.epoch().as_u64())? == frame.epoch,
        "Unexpected MLS application epoch"
    );
    let result = mls(
        state.process_message(provider, message),
        "Authenticate MLS message",
    )?;
    let Sender::Member(index) = result.sender() else {
        return Err(anyhow!("Expected a member-authored MLS message"));
    };
    ensure!(
        state.members().any(|member| member.index == *index),
        "Missing MLS sender leaf"
    );
    let credential = result.credential();
    let (account, device) = devices::credential_ids(credential)?;
    ensure!(
        account == sender
            && (frame.device == Some(device) || (frame.device.is_none() && frame.epoch == EPOCH))
            && result.aad() == aad(group, frame.id),
        "MLS sender or message identifier mismatch"
    );
    let ProcessedMessageContent::ApplicationMessage(payload) = result.into_content() else {
        return Err(anyhow!("Expected an MLS application message"));
    };
    Ok(payload.into_bytes())
}

fn aad(group: Uuid, frame: Uuid) -> Vec<u8> {
    [
        b"Diffract/MLS/v1/text".as_slice(),
        group.as_bytes(),
        frame.as_bytes(),
    ]
    .concat()
}

fn unpack(bytes: &Binary, max: usize) -> Result<MlsMessageIn> {
    ensure!(
        !bytes.0.is_empty() && bytes.0.len() <= max,
        "Invalid MLS packet size"
    );
    mls(
        MlsMessageIn::tls_deserialize_exact(&bytes.0),
        "Decode MLS packet",
    )
}

fn id(group: Uuid) -> GroupId {
    GroupId::from_slice(group.as_bytes())
}

fn load(provider: &OpenMlsRustCrypto, group: Uuid) -> Result<MlsGroup> {
    mls(
        MlsGroup::load(provider.storage(), &id(group)),
        "Load local MLS group",
    )?
    .context("MLS group state is missing from the local vault")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn signed_invitation_binds_verified_members_and_welcome() -> Result<()> {
        let alice = Identity::new(Uuid::new_v4())?;
        let bob = Identity::new(Uuid::new_v4())?;
        let alice_mls = OpenMlsRustCrypto::default();
        let bob_mls = OpenMlsRustCrypto::default();
        let package = make_package(&bob_mls, &bob)?;
        let members = BTreeMap::from([
            (alice.directory.account, alice.directory.clone()),
            (bob.directory.account, bob.directory.clone()),
        ]);
        let impostor = Identity::new(bob.directory.account)?;
        ensure!(checked_package(&alice_mls, &package, &impostor.directory).is_err());
        let checked = checked_package(&alice_mls, &package, &bob.directory)?;
        let id = Uuid::new_v4();
        let mut creation = CreateGroup {
            group: id,
            recipients: vec![Recipient {
                account: bob.directory.account,
                package: package.reference,
                reservation: Uuid::new_v4(),
            }],
            commit: Binary(vec![]),
            welcome: Binary(vec![]),
            admission: Binary(vec![]),
        };
        create(&alice_mls, &alice, &mut creation, &[checked], &members)?;
        let offer = Group {
            creator: alice.directory.account,
            creation,
        };
        let mut damaged = offer.clone();
        damaged.creation.welcome.0[10] ^= 1;
        ensure!(accept(&bob_mls, &bob, &damaged, &members).is_err());
        let mut substituted = offer.clone();
        substituted.creation.recipients[0].package.0[0] ^= 1;
        ensure!(accept(&bob_mls, &bob, &substituted, &members).is_err());
        let mut untrusted = members.clone();
        untrusted.remove(&alice.directory.account);
        ensure!(accept(&bob_mls, &bob, &offer, &untrusted).is_err());
        accept(&bob_mls, &bob, &offer, &members)?;
        confirm(&alice_mls, &offer, &members)?;

        let frame = encrypt(&alice_mls, &alice, id, Uuid::new_v4(), b"private text")?;
        assert_eq!(
            decrypt(&bob_mls, id, &frame, alice.directory.account)?,
            b"private text"
        );
        ensure!(decrypt(&bob_mls, id, &frame, alice.directory.account).is_err());
        ensure!(decrypt(
            &OpenMlsRustCrypto::default(),
            id,
            &frame,
            alice.directory.account
        )
        .is_err());
        Ok(())
    }
}
#[test]
fn identity_deserializes_the_original_managing_vault_format() -> Result<()> {
    #[derive(Serialize)]
    struct OriginalIdentity {
        directory: Directory,
        root_seed: [u8; 32],
        device_seed: [u8; 32],
    }
    let identity = Identity::new(Uuid::new_v4())?;
    let original = OriginalIdentity {
        directory: identity.directory.clone(),
        root_seed: *identity.root_seed.as_ref().context("missing root")?,
        device_seed: identity.device_seed,
    };
    let restored: Identity = canonical(&cbor(&original)?)?;
    assert!(restored.is_primary());
    assert!(restored.directory == identity.directory);
    assert_eq!(restored.device_key(), identity.device_key());
    Ok(())
}
