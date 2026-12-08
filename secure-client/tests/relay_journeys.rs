use std::path::Path;

use anyhow::{ensure, Context, Result};
use diffract_secure_client::{relay::Relay, vault::Vault, SecureClient};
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

fn sync(client: &mut SecureClient) -> Result<()> {
    let errors = client.sync()?;
    ensure!(errors.is_empty(), "Secure sync failed: {errors:?}");
    Ok(())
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
