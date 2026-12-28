import {
  chatItem, createDirectChat, expect, fillLogin, login, logout, messages,
  newAccount, openChat, reloadSignedIn, sendText, showChats, socketConnected, test,
} from "./fixtures.js";

test("registration, duplicate username, invalid password and sign-in by email", async ({ app }) => {
  const account = newAccount("register");
  const page = await app.newPage();
  await expect(page.getByRole("heading", { name: "Login" })).toBeVisible();
  await expect(page.locator("header nav")).toHaveCount(0);

  const register = async () => {
    await page.locator("#go-register").click();
    const form = page.locator("#register-form");
    await form.locator('[name="username"]').fill(account.username);
    await form.locator('[name="email"]').fill(account.email);
    await form.locator('[name="password"]').fill(account.password);
    await form.locator('[name="display_name"]').fill("Display name from registration");
    return form.getByRole("button", { name: "Register", exact: true });
  };

  const submit = await register();
  await Promise.all([socketConnected(page), submit.click()]);
  await expect(page.locator("#logout-btn")).toBeVisible();
  await reloadSignedIn(page);
  await expect(page.locator("#main")).toBeFocused();
  await expect(page.locator("#main")).toHaveCSS("outline-style", "none");
  await page.keyboard.press("Tab");
  await expect(page.locator("#post-content")).toBeFocused();
  await expect(page.locator("#post-content")).toHaveCSS("outline-style", "solid");
  await logout(page);

  await (await register()).click();
  await expect(page.locator("#register-error")).toContainText(/already|taken/i);
  await expect(page.locator("header nav")).toHaveCount(0);
  await page.locator("#go-login").click();

  await fillLogin(page, account.username, "pass-not-matching");
  await page.getByRole("button", { name: "Login", exact: true }).click();
  await expect(page.locator("#login-error")).toHaveText(/invalid/i);
  await expect(page.locator("header nav")).toHaveCount(0);

  await login(page, account, account.email);
  await page.locator('header [data-page="profile"]').click();
  await expect(page.locator("#main")).toContainText("Display name from registration");
  await logout(page);
  await page.reload();
  await expect(page.getByRole("heading", { name: "Login" })).toBeVisible();
  await expect(page.locator("header nav")).toHaveCount(0);
});

test("switching accounts in one browser hides the previous account's chat and history", async ({ app }) => {
  const [owner, peer, other] = await Promise.all([
    app.createAccount("owner"),
    app.createAccount("peer"),
    app.createAccount("other"),
  ]);
  const page = await app.newPage(owner);
  const text = "History belongs to this account";
  await createDirectChat(page, peer);
  await sendText(page, text);

  await logout(page);
  await expect(messages(page)).toHaveCount(0);
  await login(page, other);
  await showChats(page);
  await expect(page.locator("#chat-list .chat-name")).toHaveText(["Saved Messages"]);
  await expect(chatItem(page, peer.username)).toHaveCount(0);
  await expect(page.locator("#main")).not.toContainText(text);

  await logout(page);
  await login(page, owner);
  await showChats(page);
  await openChat(page, peer.username);
  await expect(messages(page).locator(".message-text")).toHaveText([text]);
});

test("concurrent page requests renew an expired access token together", async ({ app }) => {
  const account = await app.createAccount("refresh");
  const page = await app.newPage(account);
  const refreshRequests = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/auth/refresh") refreshRequests.push(request);
  });
  await page.evaluate(() => localStorage.setItem("access_token", "expired-test-session"));
  await reloadSignedIn(page);
  await expect(page.locator("#feed-list")).toContainText("No posts yet");
  await showChats(page);
  await expect(page.locator("#chat-list .chat-name")).toHaveText(["Saved Messages"]);
  expect(refreshRequests).toHaveLength(1);
});

test("two devices receive live chat, catch up offline and retain separate sessions", async ({ app }) => {
  const [owner, peer] = await Promise.all([app.createAccount("devices"), app.createAccount("friend")]);
  const [first, second, friend] = await Promise.all([
    app.newPage(owner),
    app.newPage(owner),
    app.newPage(peer),
  ]);
  await createDirectChat(first, peer);
  await Promise.all([showChats(second), showChats(friend)]);
  await Promise.all([openChat(second, peer.username), openChat(friend, owner.username)]);

  await sendText(first, "Message from device one");
  await expect(messages(second).locator(".message-text")).toHaveText(["Message from device one"]);
  await expect(messages(second)).toHaveClass(/message-mine/);
  await expect(messages(friend)).toHaveClass(/message-theirs/);
  await sendText(second, "Message from device two");
  await expect(messages(first).locator(".message-text")).toHaveText([
    "Message from device one", "Message from device two",
  ]);

  const firstToken = await first.evaluate(() => localStorage.getItem("refresh_token"));
  const secondToken = await second.evaluate(() => localStorage.getItem("refresh_token"));
  expect(Boolean(firstToken && secondToken && firstToken !== secondToken)).toBe(true);
  await logout(first);
  await sendText(friend, "Arrived while device one was signed out");
  await expect(messages(second)).toHaveCount(3);
  await expect(first.getByRole("heading", { name: "Login" })).toBeVisible();
  await expect(messages(first)).toHaveCount(0);

  // Verify session independence after the live socket check, too.
  const revoked = await first.request.post("/api/auth/refresh", { data: { refresh_token: firstToken } });
  expect(revoked.status(), "the signed-out device cannot renew its session").toBe(401);
  const refreshed = await second.request.post("/api/auth/refresh", { data: { refresh_token: secondToken } });
  expect(refreshed.status(), "the remaining device can still refresh its session").toBe(200);

  await login(first, owner);
  await showChats(first);
  await openChat(first, peer.username);
  await expect(messages(first).locator(".message-text")).toHaveText([
    "Message from device one",
    "Message from device two",
    "Arrived while device one was signed out",
  ]);

  await Promise.all([showChats(first), showChats(second)]);
  await sendText(friend, "Unread across devices");
  const firstBadge = chatItem(first, peer.username).locator(".unread-badge");
  const secondBadge = chatItem(second, peer.username).locator(".unread-badge");
  await expect(firstBadge).toBeVisible();
  await expect(secondBadge).toBeVisible();
  await openChat(first, peer.username);
  await expect(firstBadge).toBeHidden();
  await expect(secondBadge).toBeHidden();
});
