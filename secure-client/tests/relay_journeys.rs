use std::path::Path;

use anyhow::{ensure, Context, Result};
use diffract_mls_wire::Binary;
use diffract_secure_client::{relay::Relay, vault::Vault, PairingView, SecureClient};
use serde::Serialize;
use uuid::Uuid;

struct Account {
    name: String,
    password: String,
}

fn register(url: &str, label: &str) -> Result<Account> {
    #[derive(Serialize)]
    struct Registration<'a> {
        username: &'a str,
        email: String,
        password: &'a str,
    }

    let name = format!(
        "mls_{}_{}",
        label,
        &Uuid::new_v4().simple().to_string()[..10]
    );
    let password = "isolated-mls-project-fixture".to_owned();
    reqwest::blocking::Client::new()
        .post(format!("{url}/api/auth/register"))
        .json(&Registration {
            username: &name,
            email: format!("{name}@example.test"),
            password: &password,
        })
        .send()?
        .error_for_status()?;
    Ok(Account { name, password })
}

fn open(url: &str, account: &Account, file: &Path) -> Result<SecureClient> {
    let relay = Relay::login(url, &account.name, &account.password)?;
    let mut device = SecureClient::open(relay, Vault::with_test_key(file, [0x9b; 32])?)?;
    device.enroll()?;
    Ok(device)
}

fn open_additional(url: &str, account: &Account, file: &Path) -> Result<SecureClient> {
    let relay = Relay::login(url, &account.name, &account.password)?;
    SecureClient::open_additional(relay, Vault::with_test_key(file, [0x9b; 32])?)
}

fn sync(client: &mut SecureClient) -> Result<()> {
    let errors = client.sync()?;
    ensure!(errors.is_empty(), "Secure sync failed: {errors:?}");
    Ok(())
}

fn messages(client: &SecureClient, group: Uuid) -> Result<Vec<String>> {
    let room = client
        .view()?
        .conversations
        .into_iter()
        .find(|room| room.id == group)
        .context("Missing secure conversation")?;
    assert!(!room.blocked);
    Ok(room
        .history
        .into_iter()
        .map(|message| message.text)
        .collect())
}

fn pair(managing: &mut SecureClient, additional: &mut SecureClient, name: &str) -> Result<()> {
    managing.begin_pairing()?;
    let PairingView::Managing {
        code: Some(code), ..
    } = managing.view()?.pairing
    else {
        anyhow::bail!("Missing one-time pairing code");
    };
    additional.submit_pairing_code(&code, name)?;
    sync(managing)?;
    let PairingView::Managing {
        request: Some(request),
        ..
    } = managing.view()?.pairing
    else {
        anyhow::bail!("Pairing proof is missing");
    };
    managing.confirm_pairing(request.challenge)?;
    sync(managing)?;
    sync(additional)
}

#[test]
#[ignore = "requires an isolated running Diffract relay with the MLS migrations"]
fn verified_direct_and_group_text_survive_offline_delivery_and_local_restart() -> Result<()> {
    let url = std::env::var("DIFFRACT_MLS_TEST_URL")
        .context("Set DIFFRACT_MLS_TEST_URL to an isolated local relay")?;
    let fixtures = tempfile::tempdir()?;
    let alice_file = fixtures.path().join("alice.vault");
    let bob_file = fixtures.path().join("bob.vault");
    let cara_file = fixtures.path().join("cara.vault");
    let alice_account = register(&url, "alice")?;
    let bob_account = register(&url, "bob")?;
    let cara_account = register(&url, "cara")?;
    let mut alice = open(&url, &alice_account, &alice_file)?;
    let mut bob = open(&url, &bob_account, &bob_file)?;
    let mut cara = open(&url, &cara_account, &cara_file)?;
    let alice_view = alice.view()?;
    let bob_view = bob.view()?;
    let cara_view = cara.view()?;

    ensure!(alice
        .verify_contact(&bob_account.name, &cara_view.code)
        .is_err());
    ensure!(alice.start(vec![bob_view.account]).is_err());
    alice.verify_contact(&bob_account.name, &bob_view.code)?;
    bob.verify_contact(&alice_account.name, &alice_view.code)?;
    ensure!(open(
        &url,
        &bob_account,
        &fixtures.path().join("different-device.vault")
    )
    .is_err());

    let direct = alice.start(vec![bob_view.account])?;
    assert_eq!(alice.start(vec![bob_view.account])?, direct);
    sync(&mut cara)?;
    ensure!(cara.view()?.invitations.is_empty());
    drop(bob);

    let plaintext = "Привет из офлайна! 🔐\nTwice is still one message.";
    let frame = alice.queue_text(direct, plaintext)?;
    ensure!(alice.view()?.conversations[0].queued.len() == 1);
    let mut inspection = Relay::login(&url, &alice_account.name, &alice_account.password)?;
    ensure!(inspection.read(direct, 0)?.is_empty());
    drop(alice);
    let mut alice = open(&url, &alice_account, &alice_file)?;
    sync(&mut alice)?;
    let events = inspection.read(direct, 0)?;
    assert_eq!(events.len(), 1);
    assert_eq!(events[0].frame.id, frame);
    ensure!(!events[0]
        .frame
        .ciphertext
        .0
        .windows(plaintext.len())
        .any(|bytes| bytes == plaintext.as_bytes()));
    assert_eq!(
        inspection.send(direct, &events[0].frame)?.sequence,
        events[0].sequence
    );
    assert_eq!(inspection.read(direct, 0)?.len(), 1);
    ensure!(!std::fs::read(&alice_file)?
        .windows(plaintext.len())
        .any(|bytes| bytes == plaintext.as_bytes()));

    let mut bob = open(&url, &bob_account, &bob_file)?;
    sync(&mut bob)?;
    ensure!(bob
        .view()?
        .invitations
        .iter()
        .any(|invite| invite.id == direct && invite.verified));
    bob.accept(direct)?;
    sync(&mut bob)?;
    assert_eq!(bob.view()?.conversations[0].history[0].text, plaintext);
    bob.queue_text(direct, "Reply after restart")?;
    sync(&mut bob)?;
    sync(&mut alice)?;
    assert_eq!(
        alice.view()?.conversations[0].history[1].text,
        "Reply after restart"
    );

    let filename = "зашифрованный файл.txt";
    let input = fixtures.path().join(filename);
    let bytes = "Зашифрованное вложение".as_bytes().repeat(5800);
    std::fs::write(&input, &bytes)?;
    let attachment = alice.queue_file(direct, &input)?;
    drop(alice);
    let mut alice = open(&url, &alice_account, &alice_file)?;
    sync(&mut alice)?;
    sync(&mut bob)?;
    let view = bob.view()?;
    assert_eq!(view.conversations[0].history[2].id, attachment);
    assert_eq!(view.conversations[0].history[2].file_name(), Some(filename));
    let output = fixtures.path().join("received.txt");
    bob.save_file(direct, attachment, &output)?;
    assert_eq!(std::fs::read(&output)?, bytes);
    ensure!(bob.save_file(direct, attachment, &output).is_err());

    alice.verify_contact(&cara_account.name, &cara_view.code)?;
    bob.verify_contact(&cara_account.name, &cara_view.code)?;
    cara.verify_contact(&alice_account.name, &alice_view.code)?;
    cara.verify_contact(&bob_account.name, &bob_view.code)?;
    let group = alice.start(vec![bob_view.account, cara_view.account])?;
    for device in [&mut bob, &mut cara] {
        sync(device)?;
        device.accept(group)?;
    }
    cara.queue_text(group, "One MLS packet for the verified group")?;
    sync(&mut cara)?;
    for device in [&mut alice, &mut bob] {
        sync(device)?;
        let view = device.view()?;
        let room = view
            .conversations
            .iter()
            .find(|room| room.id == group)
            .context("Missing MLS group")?;
        assert_eq!(
            room.history[0].text,
            "One MLS packet for the verified group"
        );
        assert_eq!(room.history[0].sender, cara_view.account);
    }
    Ok(())
}

#[test]
#[ignore = "requires an isolated running Diffract relay with the MLS migrations"]
fn simultaneous_direct_creations_converge_on_one_verified_conversation() -> Result<()> {
    let url = std::env::var("DIFFRACT_MLS_TEST_URL")
        .context("Set DIFFRACT_MLS_TEST_URL to an isolated local relay")?;
    let fixtures = tempfile::tempdir()?;
    let alice_file = fixtures.path().join("alice.vault");
    let bob_file = fixtures.path().join("bob.vault");
    let alice_account = register(&url, "alice")?;
    let bob_account = register(&url, "bob")?;
    let mut alice = open(&url, &alice_account, &alice_file)?;
    let mut bob = open(&url, &bob_account, &bob_file)?;
    let alice_view = alice.view()?;
    let bob_view = bob.view()?;
    alice.verify_contact(&bob_account.name, &bob_view.code)?;
    bob.verify_contact(&alice_account.name, &alice_view.code)?;

    let gate = std::sync::Barrier::new(2);
    let (alice_group, bob_group) = std::thread::scope(|scope| {
        let creator = scope.spawn(|| {
            gate.wait();
            alice.start(vec![bob_view.account])
        });
        gate.wait();
        let bob_group = bob.start(vec![alice_view.account]);
        (creator.join().expect("Alice's client thread"), bob_group)
    });
    let group = alice_group?;
    assert_eq!(bob_group?, group);
    assert_eq!(alice.view()?.pending_conversations, 0);
    assert_eq!(bob.view()?.pending_conversations, 0);
    alice.queue_text(group, "Alice resolved the same conversation")?;
    bob.queue_text(group, "Bob resolved the same conversation")?;
    sync(&mut alice)?;
    sync(&mut bob)?;
    sync(&mut alice)?;
    for device in [&alice, &bob] {
        let view = device.view()?;
        assert!(view.invitations.is_empty());
        assert_eq!(view.conversations.len(), 1);
        let room = &view.conversations[0];
        assert_eq!(room.id, group);
        assert_eq!(room.history.len(), 2);
        assert_eq!(room.history[0].sender, alice_view.account);
        assert_eq!(room.history[1].sender, bob_view.account);
    }
    Ok(())
}

#[test]
#[ignore = "requires an isolated running Diffract relay with the MLS migrations"]
fn additional_device_needs_approval_and_remains_linked_after_sign_out() -> Result<()> {
    let url = std::env::var("DIFFRACT_MLS_TEST_URL")
        .context("Set DIFFRACT_MLS_TEST_URL to an isolated local relay")?;
    let fixtures = tempfile::tempdir()?;
    let managing_vault = fixtures.path().join("managing.vault");
    let additional_vault = fixtures.path().join("additional.vault");
    let owner = register(&url, "owner")?;
    let peer = register(&url, "peer")?;
    let mut managing = open(&url, &owner, &managing_vault)?;
    let mut contact = open(&url, &peer, &fixtures.path().join("peer.vault"))?;
    let owner_view = managing.view()?;
    let contact_view = contact.view()?;
    managing.verify_contact(&peer.name, &contact_view.code)?;
    contact.verify_contact(&owner.name, &owner_view.code)?;
    let group = managing.start(vec![contact_view.account])?;
    managing.queue_text(group, "Already delivered before a second device links")?;
    let old_file = fixtures.path().join("До привязки.txt");
    std::fs::write(&old_file, "Previous attachment")?;
    let old_attachment = managing.queue_file(group, &old_file)?;
    sync(&mut managing)?;
    sync(&mut contact)?;
    contact.accept(group)?;
    sync(&mut contact)?;
    let queued = contact.queue_text(group, "Queued before admission, delivered after it")?;

    let mut additional = open_additional(&url, &owner, &additional_vault)?;
    let mut outsider = open_additional(&url, &peer, &fixtures.path().join("outsider.vault"))?;
    ensure!(additional.enroll().is_err());
    ensure!(additional.begin_pairing().is_err());
    managing.begin_pairing()?;
    let PairingView::Managing {
        code: Some(code),
        request: None,
        linked: None,
        ..
    } = managing.view()?.pairing
    else {
        anyhow::bail!("Missing one-time pairing code");
    };
    ensure!(outsider
        .submit_pairing_code(&code, "Wrong account")
        .is_err());
    additional.submit_pairing_code(&code, "Рабочий ноутбук")?;
    ensure!(additional
        .submit_pairing_code(&code, "Duplicate request")
        .is_err());
    sync(&mut additional)?;
    let PairingView::Additional {
        awaiting_approval: true,
        fingerprint,
        linked: None,
    } = additional.view()?.pairing
    else {
        anyhow::bail!("The sign-in provisioned a device before explicit approval");
    };
    assert!(additional.view()?.code.is_empty());
    managing.logout()?;
    additional.logout()?;
    drop((managing, additional));

    let mut managing = open(&url, &owner, &managing_vault)?;
    let mut additional = open_additional(&url, &owner, &additional_vault)?;
    sync(&mut managing)?;
    let PairingView::Managing {
        request: Some(request),
        ..
    } = managing.view()?.pairing
    else {
        anyhow::bail!("Pending proof did not survive re-login");
    };
    assert_eq!(request.name, "Рабочий ноутбук");
    assert_eq!(request.fingerprint, fingerprint);
    ensure!(managing.confirm_pairing([0; 32]).is_err());
    managing.confirm_pairing(request.challenge)?;
    ensure!(managing.confirm_pairing(request.challenge).is_err());
    drop(managing);
    sync(&mut additional)?;
    let view = additional.view()?;
    assert_eq!(view.code, owner_view.code);
    assert!(view.conversations.is_empty());
    assert!(view.invitations.is_empty());
    ensure!(additional
        .queue_text(group, "Additional device has no group key")
        .is_err());
    let PairingView::Additional {
        awaiting_approval: false,
        linked: Some(name),
        ..
    } = view.pairing
    else {
        anyhow::bail!("Device approval did not verify");
    };
    assert_eq!(name, "Рабочий ноутбук");
    additional.logout()?;
    drop(additional);
    let mut additional = open_additional(&url, &owner, &additional_vault)?;
    assert_eq!(additional.view()?.code, owner_view.code);
    let mut managing = open(&url, &owner, &managing_vault)?;
    assert_eq!(managing.view()?.conversations[0].history.len(), 2);
    ensure!(
        matches!(managing.view()?.pairing, PairingView::Managing { linked: Some(name), code: None, .. } if name == "Рабочий ноутбук")
    );

    sync(&mut managing)?;
    let mut inspection = Relay::login(&url, &owner.name, &owner.password)?;
    let published = inspection
        .public_device(owner_view.account)?
        .context("Missing published device roster")?;
    let mut changed_key = published.clone();
    changed_key.key[0] ^= 1;
    assert!(inspection.publish_device(&changed_key).is_err());
    assert!(inspection.public_device(owner_view.account)? == Some(published));
    sync(&mut additional)?;
    sync(&mut managing)?;
    sync(&mut additional)?;
    assert!(messages(&additional, group)?.is_empty());
    assert!(additional
        .save_file(group, old_attachment, &fixtures.path().join("old-copy.txt"))
        .is_err());
    sync(&mut contact)?;
    sync(&mut additional)?;
    assert_eq!(
        messages(&additional, group)?,
        ["Queued before admission, delivered after it"]
    );
    let ordered = inspection.read(group, 0)?;
    assert_eq!(ordered.len(), 4);
    assert!(ordered[2].frame.addition.is_some());
    assert_eq!(ordered[3].frame.id, queued);
    assert_eq!(ordered[3].frame.epoch, 2);

    additional.queue_text(group, "Reply from the second device")?;
    drop(additional);
    let mut additional = open_additional(&url, &owner, &additional_vault)?;
    sync(&mut additional)?;
    sync(&mut contact)?;
    sync(&mut managing)?;
    assert_eq!(
        messages(&managing, group)?,
        [
            "Already delivered before a second device links",
            "До привязки.txt",
            "Queued before admission, delivered after it",
            "Reply from the second device"
        ]
    );
    assert_eq!(messages(&contact, group)?, messages(&managing, group)?);
    assert_eq!(
        messages(&additional, group)?,
        &messages(&managing, group)?[2..]
    );

    let path = fixtures.path().join("отчёт.txt");
    let payload = "File after device admission".as_bytes().repeat(4700);
    std::fs::write(&path, &payload)?;
    let file = contact.queue_file(group, &path)?;
    sync(&mut contact)?;
    sync(&mut additional)?;
    let output = fixtures.path().join("downloaded.txt");
    additional.save_file(group, file, &output)?;
    assert_eq!(std::fs::read(output)?, payload);
    Ok(())
}

#[test]
#[ignore = "requires an isolated running Diffract relay with the MLS migrations"]
fn two_admissions_converge_and_deliver_to_all_devices_in_a_group() -> Result<()> {
    let url = std::env::var("DIFFRACT_MLS_TEST_URL")
        .context("Set DIFFRACT_MLS_TEST_URL to an isolated local relay")?;
    let fixtures = tempfile::tempdir()?;
    let alice_account = register(&url, "alice")?;
    let bob_account = register(&url, "bob")?;
    let cara_account = register(&url, "cara")?;
    let mut alice = open(&url, &alice_account, &fixtures.path().join("alice.vault"))?;
    let mut bob = open(&url, &bob_account, &fixtures.path().join("bob.vault"))?;
    let mut cara = open(&url, &cara_account, &fixtures.path().join("cara.vault"))?;
    let alice_view = alice.view()?;
    let bob_view = bob.view()?;
    let cara_view = cara.view()?;
    alice.verify_contact(&bob_account.name, &bob_view.code)?;
    alice.verify_contact(&cara_account.name, &cara_view.code)?;
    bob.verify_contact(&alice_account.name, &alice_view.code)?;
    bob.verify_contact(&cara_account.name, &cara_view.code)?;
    cara.verify_contact(&alice_account.name, &alice_view.code)?;
    cara.verify_contact(&bob_account.name, &bob_view.code)?;

    let mut alice_extra = open_additional(
        &url,
        &alice_account,
        &fixtures.path().join("alice-extra.vault"),
    )?;
    let mut bob_extra =
        open_additional(&url, &bob_account, &fixtures.path().join("bob-extra.vault"))?;
    pair(&mut alice, &mut alice_extra, "Alice laptop")?;
    pair(&mut bob, &mut bob_extra, "Bob laptop")?;
    let group = alice.start(vec![bob_view.account, cara_view.account])?;
    for member in [&mut bob, &mut cara] {
        sync(member)?;
        member.accept(group)?;
    }
    cara.queue_text(group, "Queued while both additional devices are joining")?;

    let start = std::sync::Barrier::new(2);
    std::thread::scope(|scope| {
        let other = scope.spawn(|| {
            start.wait();
            sync(&mut alice)
        });
        start.wait();
        let bob = sync(&mut bob);
        other.join().expect("Alice's client thread")?;
        bob
    })?;
    for _ in 0..2 {
        sync(&mut alice)?;
        sync(&mut bob)?;
    }
    sync(&mut alice_extra)?;
    sync(&mut bob_extra)?;
    assert!(messages(&alice_extra, group)?.is_empty());
    assert!(messages(&bob_extra, group)?.is_empty());
    sync(&mut cara)?;
    alice_extra.queue_text(group, "Alice's additional device")?;
    bob_extra.queue_text(group, "Bob's additional device")?;
    sync(&mut alice_extra)?;
    sync(&mut bob_extra)?;
    let expected = [
        "Queued while both additional devices are joining",
        "Alice's additional device",
        "Bob's additional device",
    ];
    for device in [
        &mut alice,
        &mut bob,
        &mut cara,
        &mut alice_extra,
        &mut bob_extra,
    ] {
        sync(device)?;
        assert_eq!(messages(device, group)?, expected);
    }
    let mut inspection = Relay::login(&url, &alice_account.name, &alice_account.password)?;
    let journal = inspection.read(group, 0)?;
    assert_eq!(journal.len(), 5);
    assert!(journal[0].frame.addition.is_some() && journal[1].frame.addition.is_some());
    assert_eq!(journal[0].frame.epoch, 1);
    assert_eq!(journal[1].frame.epoch, 2);
    assert!(journal[2..].iter().all(|event| event.frame.epoch == 3));
    Ok(())
}

#[test]
#[ignore = "requires an isolated running Diffract relay with the MLS migrations"]
fn pairing_mailbox_is_account_scoped_and_retries_preserve_packets() -> Result<()> {
    let url = std::env::var("DIFFRACT_MLS_TEST_URL")
        .context("Set DIFFRACT_MLS_TEST_URL to an isolated local relay")?;
    let owner = register(&url, "owner")?;
    let other = register(&url, "other")?;
    let fixtures = tempfile::tempdir()?;
    let _owner_device = open(&url, &owner, &fixtures.path().join("owner.vault"))?;
    let _other_device = open(&url, &other, &fixtures.path().join("other.vault"))?;
    let mut relay = Relay::login(&url, &owner.name, &owner.password)?;
    let mut outsider = Relay::login(&url, &other.name, &other.password)?;
    let session = Uuid::new_v4();
    let request = Binary(vec![1; 64]);
    let approval = Binary(vec![2; 64]);
    let different = Binary(vec![3; 64]);
    relay.start_pairing(session)?;
    assert!(outsider.pairing(session).is_err());
    assert!(outsider.request_pairing(session, &request).is_err());
    assert!(relay.approve_pairing(session, &approval).is_err());
    relay.request_pairing(session, &request)?;
    relay.start_pairing(session)?;
    relay.request_pairing(session, &request)?;
    assert!(relay.request_pairing(session, &different).is_err());
    relay.approve_pairing(session, &approval)?;
    relay.approve_pairing(session, &approval)?;
    assert!(relay.approve_pairing(session, &different).is_err());
    let mailbox = relay.pairing(session)?;
    assert!(mailbox.request == Some(request));
    assert!(mailbox.approval == Some(approval));
    Ok(())
}
