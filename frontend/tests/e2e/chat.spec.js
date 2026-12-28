import {
  chatItem, composer, createDirectChat, expect, expectChat, message, messages,
  openChat, reloadSignedIn, sendText, showChats, test,
} from "./fixtures.js";

test("direct chat opens once, delivers literal multiline text and reloads in order", async ({ app }) => {
  const [alice, bob] = await Promise.all([app.createAccount("alice"), app.createAccount("bob")]);
  const [sender, recipient] = await Promise.all([app.newPage(alice), app.newPage(bob)]);
  await showChats(recipient);
  await expect(recipient.locator("#chat-list .chat-name")).toHaveText(["Saved Messages"]);
  await createDirectChat(sender, bob);
  await expect(sender.locator("#chat-messages")).toContainText("No messages yet");

  const firstLine = "Привет & <team>";
  const secondLine = "Line two — still one message";
  await composer(sender).pressSequentially(firstLine);
  await composer(sender).press("Shift+Enter");
  await sender.keyboard.insertText(secondLine);
  await expect(messages(sender)).toHaveCount(0);
  await composer(sender).press("Enter");

  const recipientChat = chatItem(recipient, alice.username);
  await expect(recipientChat).toBeVisible();
  await expect(recipientChat.locator(".unread-badge")).toBeVisible();
  await expect(recipientChat.locator(".unread-badge")).toHaveText("1");
  await openChat(recipient, alice.username);
  const body = messages(recipient).locator(".message-text");
  await expect(body).toHaveText(`${firstLine}${secondLine}`);
  await expect(body.locator("br")).toHaveCount(1);
  await expect(body.locator("team")).toHaveCount(0);
  await expect(recipientChat.locator(".unread-badge")).toBeHidden();

  await sendText(recipient, "Reply received");
  await expect(message(sender, "Reply received")).toBeVisible();
  await createDirectChat(sender, bob);
  await expect(chatItem(sender, bob.username)).toHaveCount(1);
  await reloadSignedIn(recipient);
  await showChats(recipient);
  await openChat(recipient, alice.username);
  await expect(messages(recipient).locator(".message-text")).toHaveText([
    `${firstLine}${secondLine}`, "Reply received",
  ]);
});

test("typing, unread and read indicators, message context menu and deletion", async ({ app }) => {
  const [alice, bob] = await Promise.all([app.createAccount("reader"), app.createAccount("writer")]);
  const [sender, recipient] = await Promise.all([app.newPage(alice), app.newPage(bob)]);
  await createDirectChat(sender, bob);
  await showChats(recipient);
  await openChat(recipient, alice.username);

  await composer(sender).fill("Draft in progress");
  const typing = recipient.locator("#typing-indicator");
  await expect(typing).toHaveText(`${alice.username} is typing...`);
  await expect(messages(recipient)).toHaveCount(0);
  await expect(typing).toHaveText("");

  await showChats(recipient);
  const plainText = "Keep this message";
  const deletedText = "Remove this message";
  await sendText(sender, plainText);
  await sendText(sender, deletedText);
  const senderStatus = message(sender, deletedText).locator(".msg-status");
  await expect(senderStatus).toHaveClass(/\bvisible\b/);
  await expect(senderStatus).not.toHaveClass(/\bread\b/);
  const unread = chatItem(recipient, alice.username).locator(".unread-badge");
  await expect(unread).toBeVisible();
  await expect(unread).toHaveText("2");

  await openChat(recipient, alice.username);
  await expect(unread).toBeHidden();
  await expect(senderStatus).toHaveClass(/\bread\b/);
  await reloadSignedIn(sender);
  await showChats(sender);
  await openChat(sender, bob.username);
  await expect(senderStatus).toHaveClass(/\bread\b/);

  await recipient.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await message(recipient, deletedText).locator(".message-bubble").click({ button: "right" });
  const recipientMenu = recipient.locator("#msg-ctx-menu");
  await expect(recipientMenu).toBeVisible();
  await expect(recipientMenu.locator(".ctx-item")).toHaveCount(1);
  await expect(recipientMenu.getByText("Delete for everyone", { exact: true })).toHaveCount(0);
  await recipientMenu.getByText("Copy text", { exact: true }).click();
  await expect.poll(() => recipient.evaluate(() => navigator.clipboard.readText())).toBe(deletedText);
  await expect(recipientMenu).toBeHidden();

  await message(sender, deletedText).locator(".message-bubble").click({ button: "right" });
  await sender.locator("#msg-ctx-menu").getByText("Delete for everyone", { exact: true }).click();
  await expect(message(sender, deletedText)).toHaveCount(0);
  await expect(message(recipient, deletedText)).toHaveCount(0);
  await expect(chatItem(recipient, alice.username).locator(".chat-preview")).toContainText(plainText);
  await reloadSignedIn(recipient);
  await showChats(recipient);
  await openChat(recipient, alice.username);
  await expect(messages(recipient).locator(".message-text")).toHaveText([plainText]);
});

test("a named group validates and edits members, then delivers an ordered history only to those members", async ({ app }) => {
  const [alice, bob, cara, outsider] = await Promise.all([
    app.createAccount("leader"), app.createAccount("member"), app.createAccount("third"),
    app.createAccount("outsider"),
  ]);
  const [leader, member, third, outside] = await Promise.all([
    app.newPage(alice), app.newPage(bob), app.newPage(cara), app.newPage(outsider),
  ]);
  await Promise.all([showChats(leader), showChats(member), showChats(third), showChats(outside)]);

  await leader.getByRole("button", { name: "+ New", exact: true }).click();
  await leader.getByRole("button", { name: "Group", exact: true }).click();
  const start = leader.getByRole("button", { name: "Start", exact: true });
  const error = leader.locator("#new-chat-error");
  await start.click();
  await expect(error).toHaveText("Group name required");
  const groupName = "Weekend crew";
  await leader.locator("#group-name").fill(groupName);
  await start.click();
  await expect(error).toHaveText("Add at least one member");

  const add = async (account) => {
    await leader.locator("#group-member-input").fill(account.username);
    await leader.getByRole("button", { name: "Add", exact: true }).click();
  };
  await add(bob);
  const chip = leader.locator(".user-chip").filter({ hasText: bob.username });
  await expect(chip).toBeVisible();
  await add(bob);
  await expect(error).toHaveText("Already added");
  await chip.locator(".chip-x").click();
  await expect(chip).toHaveCount(0);
  await add(bob);
  await expect(chip).toBeVisible();
  await add(cara);
  await expect(leader.locator(".user-chip")).toHaveCount(2);
  await start.click();
  await expectChat(leader, groupName);
  await expect(leader.locator("#chat-header")).toContainText("(3 members)");

  await sendText(leader, "A private group message");
  await Promise.all([openChat(member, groupName), openChat(third, groupName)]);
  await expect(message(member, "A private group message").locator(".message-sender")).toHaveText(alice.username);
  await expect(message(third, "A private group message")).toBeVisible();
  await sendText(member, "A reply for both members");
  await expect(message(leader, "A reply for both members").locator(".message-sender")).toHaveText(bob.username);
  await expect(message(third, "A reply for both members")).toBeVisible();

  await reloadSignedIn(third);
  await showChats(third);
  await openChat(third, groupName);
  await expect(messages(third).locator(".message-text")).toHaveText([
    "A private group message", "A reply for both members",
  ]);
  await showChats(outside);
  await expect(chatItem(outside, groupName)).toHaveCount(0);
  await expect(outside.locator("#main")).not.toContainText("A private group message");
});

test("live messages and switching chats are safe while an older history response is delayed", async ({ app }) => {
  const [owner, firstPeer, secondPeer] = await Promise.all([
    app.createAccount("switch"),
    app.createAccount("slow"),
    app.createAccount("fast"),
  ]);
  const [page, peer] = await Promise.all([app.newPage(owner), app.newPage(firstPeer)]);
  await createDirectChat(page, firstPeer);
  await sendText(page, "Previously stored in the first chat");
  const firstChat = chatItem(page, firstPeer.username);
  const firstChatId = await firstChat.getAttribute("data-chat-id");
  const historyURL = new RegExp(`/api/messenger/chats/${firstChatId}/messages(?:\\?|$)`);

  await showChats(peer);
  await openChat(peer, owner.username);
  await createDirectChat(page, secondPeer);
  await sendText(page, "Only the second chat contains this");

  const withDelayedHistory = async (duringDelay) => {
    let responseReady;
    let releaseResponse;
    let responseHandled;
    let intercepted = false;
    const fetched = new Promise((resolve) => { responseReady = resolve; });
    const released = new Promise((resolve) => { releaseResponse = resolve; });
    const finished = new Promise((resolve) => { responseHandled = resolve; });
    const intercept = async (route) => {
      intercepted = true;
      try {
        const response = await route.fetch();
        responseReady();
        await released;
        await route.fulfill({ response });
      } finally {
        responseHandled();
      }
    };
    await page.route(historyURL, intercept, { times: 1 });
    try {
      await firstChat.click();
      await fetched;
      await expect(composer(page)).toHaveAttribute("contenteditable", "false");
      await expect(page.getByRole("button", { name: "Send", exact: true })).toBeDisabled();
      await duringDelay();
      const responseDelivered = page.waitForResponse(historyURL);
      releaseResponse();
      await (await responseDelivered).finished();
      await page.evaluate(() => new Promise(requestAnimationFrame));
    } finally {
      releaseResponse();
      if (intercepted) await finished;
      await page.unroute(historyURL, intercept);
    }
  };

  await withDelayedHistory(async () => {
    await sendText(peer, "Arrived while loading history");
    await expect(firstChat.locator(".chat-preview")).toContainText("Arrived while loading history");
  });
  await expectChat(page, firstPeer.username);
  await expect(messages(page).locator(".message-text")).toHaveText([
    "Previously stored in the first chat", "Arrived while loading history",
  ]);

  // Re-selecting an active conversation preserves the editor and does not reload history.
  await openChat(page, secondPeer.username);
  await withDelayedHistory(() => openChat(page, secondPeer.username));
  await expectChat(page, secondPeer.username);
  await expect(messages(page).locator(".message-text")).toHaveText(["Only the second chat contains this"]);
});

test("returning to chats reuses the socket, closes emoji and restores the draft", async ({ app }) => {
  const [owner, peer] = await Promise.all([app.createAccount("editor"), app.createAccount("compose")]);
  const page = await app.newPage(owner);
  const sockets = [];
  page.on("websocket", socket => sockets.push(socket));
  await createDirectChat(page, peer);
  await composer(page).fill("An unsent draft");
  await page.getByTitle("Emoji", { exact: true }).click();
  await expect(page.locator("#emoji-dock")).toBeVisible();
  await page.getByRole("button", { name: "Feed", exact: true }).click();
  await expect(page.locator("#emoji-dock")).toHaveCount(0);
  await showChats(page);
  await openChat(page, peer.username);
  await expect(composer(page)).toHaveText("An unsent draft");
  await sendText(page, "Still connected");
  await expect(messages(page)).toHaveCount(1);
  expect(sockets.filter(socket => socket.url().includes("/api/messenger/ws"))).toHaveLength(0);
});

test("history pagination returns earlier messages without overlap", async ({ app }) => {
  const [owner, peer] = await Promise.all([app.createAccount("pages"), app.createAccount("paginate")]);
  const page = await app.newPage(owner);
  await createDirectChat(page, peer);
  const sent = ["First page seed", "Second page seed", "Third page seed", "Fourth page seed"];
  for (const text of sent) await sendText(page, text);

  const chatId = await chatItem(page, peer.username).getAttribute("data-chat-id");
  const accessToken = await page.evaluate(() => localStorage.getItem("access_token"));
  const path = `/api/messenger/chats/${chatId}/messages`;
  const getPage = async (params) => {
    const response = await page.request.get(path, {
      headers: { Authorization: `Bearer ${accessToken}` },
      params,
    });
    expect(response.status()).toBe(200);
    return response.json();
  };
  const newest = await getPage({ limit: 2 });
  expect(newest).toHaveLength(2);
  const earlier = await getPage({ limit: 2, before: newest.at(-1).created_at });
  const history = [...newest, ...earlier];
  expect(new Set(history.map((entry) => entry.id)).size).toBe(4);
  expect(history.map((entry) => JSON.parse(entry.encrypted_content).map(({ t }) => t).join("")))
    .toEqual(sent.toReversed());
});
