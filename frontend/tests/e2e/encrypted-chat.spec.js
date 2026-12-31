import {
  chatItem, createDirectChat, expect, login, logout, message, openChat, openEditorLibrary, reloadSignedIn, sendText, showChats, test,
} from "./fixtures.js";

test.skip(process.env.E2E_ENCRYPTED_WEB_CHAT !== "true", "requires encrypted web chat");

test("switching accounts in one browser keeps distinct identities, registrations and message copies", async ({ app }) => {
  const alice = await app.createAccount("switch_a");
  const bob = await app.createAccount("switch_b");
  const page = await app.newPage(bob);

  async function identity() {
    await page.locator('header [data-page="profile"]').click();
    await page.locator("#recovery-key-btn").click();
    const fingerprint = page.locator("#rk-fingerprint");
    await expect(fingerprint).toHaveText(/^[\w-]{16}$/);
    const value = await fingerprint.textContent();
    await page.locator("#rk-close").click();
    const token = await page.evaluate(() => localStorage.getItem("access_token"));
    const response = await page.request.get("/api/devices", {
      headers: { Authorization: `Bearer ${token}` },
    });
    await expect(response).toBeOK();
    const devices = await response.json();
    expect(devices).toHaveLength(1);
    expect(devices[0].is_verified).toBe(true);
    return { id: devices[0].id, fingerprint: value };
  }

  const firstB = await identity();
  await logout(page);
  await login(page, alice);
  const firstA = await identity();
  expect(firstA.fingerprint).not.toBe(firstB.fingerprint);
  expect(firstA.id).not.toBe(firstB.id);
  await createDirectChat(page, bob);
  await openEditorLibrary(page);
  const button = name => page.getByRole("button", { name, exact: true });
  await button("Added").click();
  await button("Локальный счётчик").click();
  await button("Apply").click();
  await button("Send").click();
  await expect(page.frameLocator(".message iframe").locator("b")).toHaveText("0");

  await logout(page);
  await login(page, bob);
  expect(await identity()).toEqual(firstB);
  await showChats(page);
  await openChat(page, alice.username);
  await button("Run").click();
  const counter = page.frameLocator(".message iframe").getByRole("button");
  await counter.click();
  await expect(counter).toHaveText("Нравится 1");
  await sendText(page, "Received after switching");

  await logout(page);
  await login(page, alice);
  await reloadSignedIn(page);
  expect(await identity()).toEqual(firstA);
  await showChats(page);
  await openChat(page, bob.username);
  await expect(message(page, "Received after switching")).toBeVisible();
  await expect(page.frameLocator(".message iframe").locator("b")).toHaveText("0");
});

test("a missing copy on a pending device is explained separately from a broken plugin", async ({ app }) => {
  const account = await app.createAccount("pending");
  const first = await app.newPage(account);
  const pending = await app.newPage(account, { viewport: { width: 390, height: 844 } });
  await expect(pending.locator("#device-pending-status")).toBeVisible();
  for (const page of [first, pending]) {
    await showChats(page);
    await openChat(page, "Saved Messages");
  }
  const button = (name) => pending.getByRole("button", { name, exact: true });
  await openEditorLibrary(pending);
  await button("Added").click();
  await button("Локальный счётчик").click();
  await button("Apply").click();
  await button("Send").click();
  await expect(pending.locator(".message-text")).toContainText("Confirm this device");
  await expect(pending.locator(".message iframe")).toHaveCount(0);
  const counter = first.frameLocator(".message iframe").getByRole("button");
  await counter.click();
  await expect(counter).toHaveText("Нравится 1");
});

test("a verified device approves a second device and transfers its encrypted history", async ({ app }) => {
  const [owner, peer] = await Promise.all([app.createAccount("sync"), app.createAccount("sync_peer")]);
  const first = await app.newPage(owner);
  const friend = await app.newPage(peer);
  await createDirectChat(first, peer);
  await sendText(first, "Before the new device joined");

  const second = await app.newPage(owner);
  await expect(second.locator("#device-pending-status")).toBeVisible();
  await first.locator("#approve-send-history-btn").click();
  await expect(second.locator("#device-pending-status")).toBeHidden();
  await second.locator("#download-history-btn").click();
  await expect(second.getByText(/History restored/)).toBeVisible();
  await reloadSignedIn(second);
  await showChats(second);
  await openChat(second, peer.username);
  await expect(message(second, "Before the new device joined")).toBeVisible();
  await sendText(second, "After the new device joined");
  await expect(message(first, "After the new device joined")).toBeVisible();
  await showChats(friend);
  await openChat(friend, owner.username);
  await expect(message(friend, "After the new device joined")).toBeVisible();
});

test("recovery key export checks the password and closes when leaving the profile", async ({ app }) => {
  const owner = await app.createAccount("recovery");
  const page = await app.newPage(owner);
  await page.locator('header [data-page="profile"]').click();
  await page.locator("#recovery-key-btn").click();
  await page.locator("#rk-export-btn").click();
  await page.locator("#rk-pw-input").fill("incorrect-password");
  await page.locator("#rk-pw-confirm").click();
  await expect(page.locator("#rk-pw-error")).not.toBeEmpty();
  await expect(page.locator("#rk-export-code")).toHaveCount(0);
  await page.locator("#rk-pw-input").fill(owner.password);
  await page.locator("#rk-pw-confirm").click();
  await expect(page.locator("#rk-export-code")).toHaveValue(/.+/);
  await page.locator("#rk-close").click();
  await expect(page.locator("#rk-export-code")).toHaveCount(0);
});

test("registered devices can read a message that the server stores as ciphertext", async ({ app }) => {
  const [alice, bob] = await Promise.all([app.createAccount("encrypted_a"), app.createAccount("encrypted_b")]);
  const [sender, recipient] = await Promise.all([app.newPage(alice), app.newPage(bob)]);
  await createDirectChat(sender, bob);
  await showChats(recipient);
  await openChat(recipient, alice.username);

  const text = "Only the devices should read this";
  await sendText(sender, text);
  await expect(message(recipient, text)).toBeVisible();
  await reloadSignedIn(recipient);
  await showChats(recipient);
  await openChat(recipient, alice.username);
  await expect(message(recipient, text)).toBeVisible();

  const chatId = await chatItem(sender, bob.username).getAttribute("data-chat-id");
  const accessToken = await sender.evaluate(() => localStorage.getItem("access_token"));
  const response = await sender.request.get(`/api/messenger/chats/${chatId}/messages`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  await expect(response).toBeOK();
  expect(await response.json()).toMatchObject([{ encrypted_content: "e2ee", nonce: "" }]);
});
