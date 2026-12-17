use std::collections::{BTreeMap, BTreeSet};

use diffract_mls_wire::{roster as signed, Addition, DeviceWelcome, Event, PublicDevice};

use super::*;

pub fn credential_ids(credential: &Credential) -> Result<(Uuid, Uuid)> {
    let data = credential.serialized_content();
    ensure!(
        credential.credential_type() == CredentialType::Basic && data.len() == 64,
        "Invalid Diffract MLS credential"
    );
    Ok((
        Uuid::from_slice(&data[..16])?,
        Uuid::from_slice(&data[16..32])?,
    ))
}

pub fn make_package(
    provider: &OpenMlsRustCrypto,
    identity: &Identity,
    directory: &Directory,
    publication: &PublicDevice,
) -> Result<diffract_mls_wire::KeyPackage> {
    ensure!(
        identity.directory.account == directory.account
            && identity.directory.device == publication.device
            && identity.device_key() == publication.key,
        "The public roster does not authorize this device"
    );
    make_package_for(
        provider,
        identity,
        &signed::additional(directory, publication)?.into(),
    )
}

pub fn discard(provider: &OpenMlsRustCrypto, group: Uuid) -> Result<()> {
    mls(
        load(provider, group)?.clear_pending_commit(provider.storage()),
        "Clear superseded device Commit",
    )
}

pub fn stage(
    provider: &OpenMlsRustCrypto,
    identity: &Identity,
    room: &Group,
    mut addition: Addition,
    package: &diffract_mls_wire::KeyPackage,
) -> Result<Frame> {
    let id = room.creation.group;
    let account = identity.directory.account;
    let mut group = load(provider, id)?;
    let directory = &identity.directory;
    let target = addition
        .additional_devices
        .iter()
        .find(|(owner, publication)| *owner == account && publication.device == addition.target)
        .context("Missing signed roster for the target device")?;
    let credential: Roster = signed::additional(directory, &target.1)?.into();
    ensure!(
        package.reference == addition.package,
        "Unexpected device KeyPackage reference"
    );
    let package = checked_package_for(provider, package, &credential)?;
    let after = members(room, &addition)?;
    check_before(group.members(), &after, addition.target)?;
    let mut frame = Frame {
        id: Uuid::new_v4(),
        epoch: i64::try_from(group.epoch().as_u64())?,
        ciphertext: Binary(vec![]),
        device: Some(directory.device),
        addition: Some(addition.clone()),
    };
    group.set_aad(signed::admission_aad(id, account, &frame)?.to_vec());
    let (commit, welcome, _) = mls(
        group.add_members(provider, &identity.signer(), &[package]),
        "Stage device admission",
    )?;
    frame.ciphertext = Binary(mls(
        commit.tls_serialize_detached(),
        "Encode device Commit",
    )?);
    addition.welcome = Binary(mls(
        welcome.tls_serialize_detached(),
        "Encode device Welcome",
    )?);
    frame.addition = Some(addition);
    let transcript = group
        .pending_commit()
        .context("Missing staged device Commit")?
        .group_context()
        .confirmed_transcript_hash()
        .try_into()?;
    let admission = signed::sign_admission(id, account, &frame, transcript, |bytes| {
        identity.sign_device(bytes)
    })?;
    frame
        .addition
        .as_mut()
        .context("Missing device admission")?
        .admission = admission;
    Ok(frame)
}

pub fn apply(
    provider: &OpenMlsRustCrypto,
    room: &Group,
    event: &Event,
    own_echo: bool,
) -> Result<()> {
    let id = room.creation.group;
    let (addition, roster, after, aad, transcript) = verify_event(room, event)?;
    let mut group = load(provider, id)?;
    let epoch = next_epoch(&event.frame)?;
    ensure!(
        group.epoch().as_u64() == epoch - 1,
        "Unexpected device Commit epoch"
    );
    check_before(group.members(), &after, addition.target)?;
    if own_echo {
        let staged = group
            .pending_commit()
            .context("Missing pending device Commit")?;
        check_proposals(provider, staged, addition, &after, &transcript, epoch)?;
        mls(
            group.merge_pending_commit(provider),
            "Merge confirmed device Commit",
        )?;
    } else {
        let message = device_commit(id, &event.frame, &aad)?;
        let result = mls(
            group.process_message(provider, message),
            "Authenticate device Commit",
        )?;
        let Sender::Member(index) = result.sender() else {
            return Err(anyhow!("Unknown device Commit author"));
        };
        let signer = group
            .members()
            .find(|member| member.index == *index)
            .context("Missing device Commit leaf")?;
        ensure!(
            roster.matches(result.credential(), &signer.signature_key) && result.aad() == aad,
            "Device Commit author does not match the verified managing device"
        );
        let ProcessedMessageContent::StagedCommitMessage(staged) = result.into_content() else {
            return Err(anyhow!("Expected staged device Commit"));
        };
        check_proposals(provider, &staged, addition, &after, &transcript, epoch)?;
        mls(
            group.merge_staged_commit(provider, *staged),
            "Merge verified device Commit",
        )?;
    }
    check_leaves(group.members(), &after)
}

pub fn join(
    provider: &OpenMlsRustCrypto,
    identity: &Identity,
    directory: &Directory,
    welcome: &DeviceWelcome,
) -> Result<()> {
    let event = &welcome.event;
    let id = welcome.group.creation.group;
    let (addition, author, after, aad, transcript) = verify_event(&welcome.group, event)?;
    ensure!(
        event.sender == identity.directory.account
            && addition.target == identity.directory.device
            && addition.directories.iter().any(|entry| entry == directory),
        "Welcome does not match the paired managing device"
    );
    let own = after
        .iter()
        .find(|entry| entry.device() == addition.target)
        .context("Missing authorized local leaf")?;
    ensure!(
        own.account() == identity.directory.account && own.device_key() == identity.device_key(),
        "Welcome targets a different key"
    );
    device_commit(id, &event.frame, &aad)?;
    let staged = stage_welcome(provider, &addition.welcome, &addition.package)?;
    let context = staged.group_context();
    ensure!(
        context.group_id().as_slice() == id.as_bytes()
            && context.epoch().as_u64() == next_epoch(&event.frame)?
            && context.confirmed_transcript_hash() == transcript
            && context.ciphersuite() == SUITE,
        "Welcome does not match the authenticated device admission"
    );
    let signer = mls(staged.welcome_sender(), "Find device Welcome signer")?;
    ensure!(
        author.matches(signer.credential(), signer.signature_key().as_slice()),
        "Unexpected device Welcome author"
    );
    check_leaves(staged.members(), &after)?;
    mls(
        staged.into_group(provider),
        "Join the MLS group on the additional device",
    )?;
    Ok(())
}

fn next_epoch(frame: &Frame) -> Result<u64> {
    ensure!(frame.epoch >= EPOCH, "Invalid device admission epoch");
    Ok(u64::try_from(
        frame
            .epoch
            .checked_add(1)
            .context("Device admission epoch overflow")?,
    )?)
}

type Verified<'a> = (&'a Addition, Roster, Vec<Roster>, [u8; 32], [u8; 32]);

fn verify_event<'a>(room: &Group, event: &'a Event) -> Result<Verified<'a>> {
    let addition = event
        .frame
        .addition
        .as_ref()
        .context("Missing device admission")?;
    ensure!(
        addition.after >= 0
            && addition.after.checked_add(1) == Some(event.sequence)
            && addition.admission.0.len() <= MAX_KEY_PACKAGE_BYTES
            && addition.package.0.len() == 32,
        "Invalid device admission bounds"
    );
    let author = addition
        .directories
        .iter()
        .find(|directory| directory.account == event.sender)
        .context("Unknown device admission author")?;
    let (aad, transcript) =
        signed::verify_admission(author, room.creation.group, event.sender, &event.frame)?;
    let after = members(room, addition)?;
    ensure!(
        after
            .iter()
            .any(|leaf| leaf.account() == event.sender && leaf.device() == addition.target),
        "A managing device can only add a device for its own account"
    );
    Ok((addition, roster(author)?, after, aad, transcript))
}

fn members(room: &Group, addition: &Addition) -> Result<Vec<Roster>> {
    ensure!(
        (2..=MAX_MEMBERS).contains(&addition.directories.len())
            && addition.additional_devices.len() <= MAX_MEMBERS,
        "Invalid device roster size"
    );
    let directories: BTreeMap<_, _> = addition
        .directories
        .iter()
        .map(|directory| (directory.account, directory.clone()))
        .collect();
    let expected_accounts: BTreeSet<_> = std::iter::once(room.creator)
        .chain(room.creation.recipients.iter().map(|peer| peer.account))
        .collect();
    ensure!(
        directories.len() == addition.directories.len()
            && directories.keys().copied().eq(expected_accounts),
        "Device admission changed the original accounts"
    );
    check_admission(room, &directories)?;
    let mut leaves = directories
        .values()
        .map(roster)
        .collect::<Result<Vec<_>>>()?;
    let mut accounts = BTreeSet::new();
    let mut devices: BTreeSet<_> = leaves.iter().map(Roster::device).collect();
    ensure!(
        devices.len() == leaves.len(),
        "Duplicate managing device identifier"
    );
    for (account, publication) in &addition.additional_devices {
        ensure!(
            accounts.insert(*account) && devices.insert(publication.device),
            "Duplicate additional MLS device"
        );
        let directory = directories
            .get(account)
            .context("Unknown additional device account")?;
        leaves.push(signed::additional(directory, publication)?.into());
    }
    Ok(leaves)
}

fn check_before(
    actual: impl Iterator<Item = Member>,
    after: &[Roster],
    target: Uuid,
) -> Result<()> {
    let expected: Vec<_> = after
        .iter()
        .filter(|leaf| leaf.device() != target)
        .cloned()
        .collect();
    ensure!(
        expected.len() + 1 == after.len(),
        "Missing target device from admission"
    );
    check_leaves(actual, &expected)
}

fn check_leaves(actual: impl Iterator<Item = Member>, expected: &[Roster]) -> Result<()> {
    let mut remaining: Vec<_> = expected.iter().collect();
    for member in actual {
        let index = remaining
            .iter()
            .position(|leaf| leaf.matches(&member.credential, &member.signature_key))
            .context("MLS tree contains a changed or unapproved device")?;
        remaining.swap_remove(index);
    }
    ensure!(
        remaining.is_empty(),
        "MLS tree is missing an authorized device"
    );
    Ok(())
}

fn device_commit(group: Uuid, frame: &Frame, aad: &[u8; 32]) -> Result<ProtocolMessage> {
    let MlsMessageBodyIn::PrivateMessage(message) =
        unpack(&frame.ciphertext, MAX_WELCOME_BYTES)?.extract()
    else {
        return Err(anyhow!("Expected a private MLS Commit"));
    };
    ensure!(
        message.content_type() == ContentType::Commit
            && message.group_id().as_slice() == group.as_bytes()
            && message.epoch().as_u64() == next_epoch(frame)? - 1
            && message.aad() == aad,
        "Device Commit context mismatch"
    );
    Ok(ProtocolMessage::from(message))
}

fn check_proposals(
    provider: &OpenMlsRustCrypto,
    staged: &StagedCommit,
    addition: &Addition,
    after: &[Roster],
    transcript: &[u8; 32],
    epoch: u64,
) -> Result<()> {
    let target = after
        .iter()
        .find(|leaf| leaf.device() == addition.target)
        .context("Missing authorized target")?;
    ensure!(
        staged.queued_proposals().count() == 1 && staged.update_path_leaf_node().is_some(),
        "Expected exactly one Add and an update path"
    );
    let proposal = staged
        .add_proposals()
        .next()
        .context("Expected an Add for the authorized device")?;
    let package = proposal.add_proposal().key_package();
    let leaf = package.leaf_node();
    ensure!(
        target.matches(leaf.credential(), leaf.signature_key().as_slice())
            && mls(
                package.hash_ref(provider.crypto()),
                "Hash committed device package"
            )?
            .as_slice()
                == addition.package.0
            && staged.group_context().epoch().as_u64() == epoch
            && staged.group_context().confirmed_transcript_hash() == transcript,
        "Staged device Commit does not match admission"
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn newly_admitted_leaf_cannot_decrypt_an_earlier_epoch() -> Result<()> {
        let managing = Identity::new(Uuid::new_v4())?;
        let peer = Identity::new(Uuid::new_v4())?;
        let additional = Identity::additional(managing.directory.account);
        let managing_mls = OpenMlsRustCrypto::default();
        let peer_mls = OpenMlsRustCrypto::default();
        let new_mls = OpenMlsRustCrypto::default();
        let peer_package = super::super::make_package(&peer_mls, &peer)?;
        let peer_key = checked_package(&managing_mls, &peer_package, &peer.directory)?;
        let id = Uuid::new_v4();
        let mut creation = CreateGroup {
            group: id,
            recipients: vec![Recipient {
                account: peer.directory.account,
                package: peer_package.reference,
                reservation: Uuid::new_v4(),
            }],
            commit: Binary(vec![]),
            welcome: Binary(vec![]),
            admission: Binary(vec![]),
        };
        let directories = BTreeMap::from([
            (managing.directory.account, managing.directory.clone()),
            (peer.directory.account, peer.directory.clone()),
        ]);
        create(
            &managing_mls,
            &managing,
            &mut creation,
            &[peer_key],
            &directories,
        )?;
        let group = Group {
            creator: managing.directory.account,
            creation,
        };
        confirm(&managing_mls, &group, &directories)?;
        accept(&peer_mls, &peer, &group, &directories)?;
        let historical = encrypt(
            &managing_mls,
            &managing,
            id,
            Uuid::new_v4(),
            b"Earlier epoch",
        )?;
        assert_eq!(
            decrypt(&peer_mls, id, &historical, group.creator)?,
            b"Earlier epoch"
        );

        let publication = signed::issue(
            &managing.directory,
            additional.directory.device,
            additional.device_key(),
            |bytes| managing.sign_roster(bytes),
        )?;
        let package = make_package(&new_mls, &additional, &managing.directory, &publication)?;
        let addition = Addition {
            target: additional.directory.device,
            after: 1,
            reservation: Uuid::new_v4(),
            package: package.reference.clone(),
            directories: directories.into_values().collect(),
            additional_devices: vec![(group.creator, publication)],
            welcome: Binary(vec![]),
            admission: Binary(vec![]),
        };
        let frame = stage(&managing_mls, &managing, &group, addition, &package)?;
        let event = Event {
            sequence: 2,
            sender: group.creator,
            frame,
        };
        let mut changed = event.clone();
        changed.sequence += 1;
        assert!(verify_event(&group, &changed).is_err());
        let mut changed = event.clone();
        changed
            .frame
            .addition
            .as_mut()
            .context("missing device addition")?
            .welcome
            .0[0] ^= 1;
        assert!(verify_event(&group, &changed).is_err());

        apply(&managing_mls, &group, &event, true)?;
        apply(&peer_mls, &group, &event, false)?;
        let authorized = DeviceWelcome { group, event };
        join(&new_mls, &additional, &managing.directory, &authorized)?;
        let old_packet = unpack(
            &historical.ciphertext,
            diffract_mls_wire::MAX_APPLICATION_BYTES,
        )?
        .try_into_protocol_message()
        .map_err(|_| anyhow!("Invalid test packet"))?;
        // Check the MLS keys directly, independent of the app's journal cursor and epoch guard.
        assert!(load(&new_mls, id)?
            .process_message(&new_mls, old_packet)
            .is_err());
        let fresh = encrypt(&peer_mls, &peer, id, Uuid::new_v4(), b"New epoch")?;
        assert_eq!(
            decrypt(&new_mls, id, &fresh, peer.directory.account)?,
            b"New epoch"
        );
        Ok(())
    }
}
