import {
  createDirectChat, expect, login, logout, openChat, reloadSignedIn, showChats, test,
} from "./fixtures.js";

const button = (root, name) => root.getByRole("button", { name, exact: true });
const running = root => root.frameLocator("iframe:not([inert])");
const post = page => page.locator(".post-card");

// These functions are pasted into the editor and executed inside the sandbox.
function controls() {
  function display(name) {
    const output = document.createElement("output");
    output.id = name;
    document.body.append(output);
    return value => { output.textContent = JSON.stringify(value); };
  }
  const status = display("status");
  function action(name, run) {
    const button = document.createElement("button");
    button.textContent = name;
    button.onclick = async () => {
      status(null);
      try {
        status(await run() ?? "ok");
      } catch (error) {
        status(error.code || error.message);
      }
    };
    document.body.append(button);
  }
  return { action, display };
}

async function edit(page, example) {
  await button(page, "Code editor").click();
  for (const [tab, source] of [
    ["HTML", "<strong>Play</strong>"],
    ["JavaScript", `(${example})( (${controls})(), plugin );`],
  ]) {
    await page.getByRole("tab", { name: tab, exact: true }).click();
    await page.locator(".cm-content").press("ControlOrMeta+a");
    await page.keyboard.insertText(source);
  }
}

async function publish(page, example) {
  await edit(page, example);
  const response = page.waitForResponse(r => r.url().endsWith("/api/posts") && r.request().method() === "POST");
  await button(page, "Post").click();
  const result = await response;
  expect(result.ok()).toBe(true);
  await expect(running(post(page)).locator("#status")).toBeAttached();
  return result.json();
}

async function watch(page, author) {
  await page.goto("/#/users/" + author.username);
  await button(post(page), "Run").click();
  return running(post(page));
}

async function press(frame, name, result = "ok") {
  await button(frame, name).click();
  await expect(frame.locator("#status")).toHaveText(JSON.stringify(result));
}

function players({ display, action }, plugin) {
  function player(name, api) {
    const show = display(name);
    api.local.get("volume").then(show);
    action(name, async () => {
      await api.local.set("volume", name === "left" ? 20 : 80);
      show(await api.local.get("volume"));
    });
  }
  player("root", plugin);
  for (const name of ["left", "right"]) {
    plugin.run(name, group => group.run("player", api => player(name, api)));
  }
}

test("saved message keeps each nested player's volume separate from preview and root", async ({ app }) => {
  const page = await app.newPage(await app.createAccount("volume"));
  await showChats(page);
  await openChat(page, "Saved Messages");
  await edit(page, players);
  await button(page, "Preview").click();
  const preview = page.frameLocator('iframe[title="Preview"]');
  await press(preview, "left");
  await expect(preview.locator("#left")).toHaveText("20");
  await button(page, "Send").click();
  const frame = running(page.locator(".message"));
  await expect(frame.locator("#left")).toHaveText("null");
  await press(frame, "left");
  await press(frame, "right");
  await reloadSignedIn(page);
  await showChats(page);
  await openChat(page, "Saved Messages");
  await expect(frame.locator("#root")).toHaveText("null");
  await expect(frame.locator("#left")).toHaveText("20");
  await expect(frame.locator("#right")).toHaveText("80");
  await edit(page, players);
  await button(page, "Send").click();
  const messages = page.locator(".message");
  await expect(messages).toHaveCount(2);
  await expect(running(messages.last()).locator("#left")).toHaveText("null");
  await expect(running(messages.first()).locator("#left")).toHaveText("20");
});

function puzzle({ action, display }, plugin) {
  const progress = display("progress");
  plugin.personal.subscribe("level", progress);
  plugin.local.get("device").then(display("device"));
  action("Solve", async () => {
    const level = await plugin.personal.get("level");
    await plugin.personal.set("level", (level ?? 0) + 1);
    await plugin.local.set("device", "played");
  });
  action("Reset", async () => { await plugin.personal.delete("level"); });
}

test("puzzle progress follows the account across devices, local settings stay on each device", async ({ app }) => {
  const author = await app.createAccount("puzzle");
  const first = await app.newPage(author);
  await publish(first, puzzle);
  const one = running(post(first));
  await expect(one.locator("#progress")).toHaveText("null");
  await press(one, "Solve");
  const second = await app.newPage(author);
  await second.goto("/#/users/" + author.username);
  const two = running(post(second));
  await expect(two.locator("#progress")).toHaveText("1");
  await expect(two.locator("#device")).toHaveText("null");
  await press(two, "Solve");
  await expect(one.locator("#progress")).toHaveText("2");
  await reloadSignedIn(first);
  await expect(one.locator("#device")).toHaveText('"played"');
  await logout(first);
  await login(first, await app.createAccount("other"));
  const reader = await watch(first, author);
  await expect(reader.locator("#progress")).toHaveText("null");
  await expect(reader.locator("#device")).toHaveText("null");
  await press(reader, "Solve");
  await expect(reader.locator("#progress")).toHaveText("1");
  await press(two, "Reset");
  await expect(two.locator("#progress")).toHaveText("null");
  await reloadSignedIn(first);
  await button(post(first), "Run").click();
  await expect(reader.locator("#progress")).toHaveText("1");
});

function game({ action, display }, plugin) {
  const { session, shared, events } = plugin;
  const players = display("players");
  const host = display("host");
  let guest;
  session.subscribe(state => {
    players(state.participants.map(player => player.userId));
    host(state.ended ? "ended" : state.hostId);
    guest = state.participants.find(player => player.userId !== state.authorId)?.userId;
  });
  shared.subscribe("board", display("board"));
  action("Open", async () => { await session.configure({ maxPlayers: 2, emit: true }); });
  action("Join", async () => { await session.join(); });
  action("Play", async () => { await session.setPermissions(guest, { write: true, emit: false }); });
  action("Pass", async () => { await session.transferHost(guest); });
  action("End", async () => { await session.end(); });
  action("Move", async () => { await shared.set("board", "e4", 0); });
  action("Clear", async () => { await shared.delete("board", 1); });
  action("Vote", async () => { await events.append("vote", "yes"); });
  action("Votes", async () => (await events.read()).events.map(e => [e.userId, e.data]));
}

test("last seat, independent rights, competing board moves and host transfer", async ({ app }) => {
  const [author, a, b] = await Promise.all(["host", "guest", "viewer"].map(app.createAccount));
  const [writer, first, second] = await Promise.all([author, a, b].map(user => app.newPage(user)));
  const { id } = await publish(writer, game);
  const owner = running(post(writer));
  await press(owner, "Open");
  const frames = await Promise.all([first, second].map(page => watch(page, author)));
  for (const frame of frames) {
    await expect(frame.locator("#players")).toHaveText(JSON.stringify([author.id]));
    await expect(frame.locator("#host")).toHaveText(JSON.stringify(author.id));
  }
  await Promise.all(frames.map(frame => button(frame, "Join").click()));
  await expect.poll(async () => Promise.all(frames.map(frame => frame.locator("#status").textContent())))
    .toContain('"ok"');
  const index = await frames[0].locator("#status").textContent() === '"ok"' ? 0 : 1;
  const player = frames[index], viewer = frames[1 - index];
  const guest = [a, b][index], observer = [first, second][1 - index];
  await expect(viewer.locator("#status")).toHaveText('"CONFLICT"');
  await expect(owner.locator("#players")).toContainText(guest.id);
  await press(viewer, "Move", "FORBIDDEN");
  await press(viewer, "Vote", "FORBIDDEN");
  const token = await observer.evaluate(() => localStorage.getItem("access_token"));
  const response = await observer.request.post("/api/plugin-state/post/" + id, {
    headers: { Authorization: "Bearer " + token },
    data: { path: [], op: "shared.set", key: "board", value: "forged", userId: author.id },
  });
  expect(response.status()).toBe(403);
  await press(player, "Vote");
  await press(viewer, "Votes", [[guest.id, "yes"]]);
  await press(player, "Move", "FORBIDDEN");
  await press(owner, "Play");
  await press(player, "Vote", "FORBIDDEN");
  await Promise.all([owner, player].map(frame => button(frame, "Move").click()));
  await expect.poll(async () => (await Promise.all([owner, player].map(frame =>
    frame.locator("#status").textContent()))).sort()).toEqual(['"CONFLICT"', '"ok"']);
  await expect(viewer.locator("#board")).toContainText('"e4"');
  await press(player, "Clear");
  await expect(viewer.locator("#board")).toContainText('"value":null');
  await press(owner, "Pass");
  await expect(viewer.locator("#host")).toHaveText(JSON.stringify(guest.id));
  await press(owner, "End", "FORBIDDEN");
  await press(player, "End");
  await expect(viewer.locator("#host")).toHaveText('"ended"');
});

function counter({ action, display }, plugin) {
  const { events, session } = plugin;
  const show = display("count");
  let count = 0;
  events.subscribe(0, page => {
    if (page.snapshot) count = page.snapshot.value;
    for (const event of page.events) count += event.data;
    show(count);
  });
  action("Start", async () => {
    await session.configure({ emit: true });
    for (let i = 0; i < 5; i++) await events.append("tap", 1);
  });
  action("Join", async () => { await session.join(); });
  action("Tap", async () => { await events.append("tap", 1, "0ecbc974-e05f-4f45-8bda-8a4c218050e0"); });
  action("Again", async () => { await events.append("tap", 1); });
  action("Save", async () => { await events.compact(7, 7); });
  action("Recover", async () => {
    const { snapshot, events: tail } = await events.read(2);
    return [snapshot.through, snapshot.value, tail.map(e => e.seq)];
  });
  action("Too large", async () => { await events.append("tap", "a".repeat(4096)); });
}

test("two simultaneous taps turn 5 into 7, retries and compaction preserve the count", async ({ app }) => {
  const author = await app.createAccount("counter");
  const page = await app.newPage(author);
  await publish(page, counter);
  const host = running(post(page));
  await press(host, "Start");
  const reader = await app.newPage(await app.createAccount("tap"));
  const guest = await watch(reader, author);
  await expect(guest.locator("#count")).toHaveText("5");
  await press(guest, "Join");
  await Promise.all([host, guest].map(frame => press(frame, "Tap")));
  await expect(guest.locator("#count")).toHaveText("7");
  await press(guest, "Tap");
  await press(guest, "Save", "FORBIDDEN");
  await press(host, "Too large", "QUOTA");
  await Promise.all([press(host, "Save"), press(guest, "Again")]);
  await press(guest, "Recover", [7, 7, [8]]);
  await expect(host.locator("#count")).toHaveText("8");
  await button(guest, "Tap").click({ button: "right" });
  await button(reader, "Stop execution").click();
  await expect(button(post(reader), "Run")).toBeVisible();
  const polls = [];
  reader.on("request", r => {
    if (r.url().includes("/api/plugin-state/")) polls.push(r.postDataJSON().op);
  });
  await reloadSignedIn(page);
  await expect(host.locator("#count")).toHaveText("8");
  await press(host, "Again");
  await expect(host.locator("#count")).toHaveText("9");
  expect(polls).toEqual([]);
  await button(post(reader), "Run").click();
  await expect(guest.locator("#count")).toHaveText("9");
});

function privateBoard({ action, display }, plugin) {
  plugin.shared.subscribe("secret-square", display("board"));
  const votes = display("votes");
  plugin.events.subscribe(0, page => votes(page.events.map(e => [e.type, e.data])));
  action("Read", () => plugin.personal.get("secret-note").then(value => [value]));
  action("Save", async () => {
    await plugin.shared.set("secret-square", "secret-move");
    await plugin.personal.set("secret-note", "secret-hint");
    await plugin.events.append("secret-vote", "secret-choice");
  });
}

test("private chat delivers encrypted board and votes but keeps puzzle hints personal", async ({ app }) => {
  test.skip(process.env.E2E_ENCRYPTED_WEB_CHAT !== "true", "requires encrypted web chat");
  const sender = await app.createAccount("sender");
  const peer = await app.createAccount("peer");
  const [writer, reader] = await Promise.all([app.newPage(sender), app.newPage(peer)]);
  await createDirectChat(writer, peer);
  await showChats(reader);
  await openChat(reader, sender.username);
  await edit(writer, privateBoard);
  await button(writer, "Send").click();
  await button(reader.locator(".message"), "Run").click();
  const own = running(writer.locator(".message"));
  const other = running(reader.locator(".message"));
  await expect(other.locator("#board")).toContainText('"value":null');
  const requests = [];
  writer.on("request", request => {
    if (request.url().includes("/api/plugin-state/message/") && request.method() === "POST") {
      requests.push(request.postDataJSON());
    }
  });
  await press(own, "Save");
  await press(own, "Read", ["secret-hint"]);
  await press(other, "Read", [null]);
  await expect(other.locator("#board")).toContainText("secret-move");
  await expect(other.locator("#votes")).toHaveText('[["secret-vote","secret-choice"]]');
  expect(JSON.stringify(requests)).not.toContain("secret-");
  const writes = requests.filter(r => r.value);
  expect(writes.map(r => r.op)).toEqual(["shared.set", "personal.set", "events.append"]);
  for (const { value } of writes) {
    expect(value).toMatchObject({ sealed: 1, iv: expect.any(String), data: expect.any(String) });
    expect(value.keys.length).toBeGreaterThan(0);
  }
});
