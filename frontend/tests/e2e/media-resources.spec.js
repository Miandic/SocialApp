import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { composer, createDirectChat, expect, login, logout, messages, openChat, reloadSignedIn, showChats, test } from "./fixtures.js";

// Exercise the reduced layout width caused by classic desktop scrollbars.
test.use({ launchOptions: { ignoreDefaultArgs: ["--hide-scrollbars"] } });

const button = (root, name) => root.getByRole("button", { name, exact: true });
const pixel = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

async function files(input, event, names, base64 = pixel, type = "image/png") {
  await input.evaluate((element, { event, names, base64, type }) => {
    const data = new DataTransfer();
    const bytes = Uint8Array.from(atob(base64), c => c.charCodeAt(0));
    for (const name of names) data.items.add(new File([bytes], name, { type }));
    const options = { bubbles: true, cancelable: true };
    element.dispatchEvent(event === "paste"
      ? new ClipboardEvent(event, { ...options, clipboardData: data })
      : new DragEvent(event, { ...options, dataTransfer: data }));
  }, { event, names, base64, type });
}

async function auth(page) {
  return { Authorization: "Bearer " + await page.evaluate(() => localStorage.getItem("access_token")) };
}

test("the server can reject a stale binding without discarding the editor", async ({ app }) => {
  const page = await app.newPage(await app.createAccount("mreject"));
  await showChats(page);
  await openChat(page, "Saved Messages");
  await files(composer(page), "paste", ["test.png"]);
  await button(page.locator(".plugin-library"), "Фото").click();
  await button(page, "Apply").click();
  await page.route("**/api/media/resources?*", route =>
    route.fulfill({ json: { id: randomUUID() } }), { times: 1 });
  await button(page, "Send").click();
  await expect(page.locator(".toast")).toContainText("Could not save");
  await expect(page.locator(".document-code .cm-content")).toContainText("media:");
  await expect(messages(page)).toHaveCount(0);
  await button(page, "Send").click();
  await expect(messages(page).frameLocator("iframe").locator("img")).toHaveJSProperty("naturalWidth", 1);
});

test("a draft cannot upload under an account opened in another tab", async ({ app }) => {
  const page = await app.newPage(await app.createAccount("mtab"));
  await files(page.locator("#post-content"), "drop", ["private.png"]);
  await button(page.locator(".plugin-library"), "Фото").click();
  await button(page, "Apply").click();
  const other = await page.context().newPage();
  await other.goto("/");
  await logout(other);
  await login(other, await app.createAccount("mswitch"));
  const writes = [];
  page.on("request", req => {
    if (req.method() === "POST") writes.push(req.url());
  });
  await button(page, "Post").click();
  await expect(page.locator(".toast")).toContainText("Account changed");
  expect(writes).toEqual([]);
});

test("pasting a gallery filters the collection, uploads on submit and survives a reload", async ({ app }) => {
  const page = await app.newPage(await app.createAccount("mgal"), { viewport: { width: 390, height: 844 } });
  const uploads = [];
  page.on("request", req => {
    if (req.method() === "POST" && req.url().includes("/api/media/resources")) uploads.push(req.url());
  });
  const field = page.locator("#post-content");
  await field.fill("Start");
  await field.press("End");
  await files(field, "paste", ["a.png", "b.png"]);
  const panel = page.locator(".plugin-library");
  await expect(button(panel, "Видео")).toHaveCount(0);
  await button(panel, "Галерея").click();
  await button(panel, "Apply").click();
  await expect(page.locator(".document-code .cm-content")).toContainText("Start");
  expect(uploads).toEqual([]);
  const outgoing = page.waitForRequest("**/api/posts");
  await button(page, "Post").click();
  const { document } = (await outgoing).postDataJSON();
  expect(document.media).toHaveLength(2);
  expect(document.media[0].ref).not.toBe(document.media[1].ref);
  expect(document.media[0].id).toBe(document.media[1].id);
  expect(document.media[0]).not.toHaveProperty("file");
  const pictures = page.frameLocator(".post-card iframe").locator("[data-media-gallery] img");
  await expect(pictures).toHaveCount(2);
  await reloadSignedIn(page);
  await expect(pictures).toHaveCount(2);
  await expect.poll(() => pictures.evaluateAll(items => items.map(item => item.naturalWidth))).toEqual([1, 1]);
  const frame = page.frameLocator(".post-card iframe");
  await pictures.first().press("Enter");
  await expect(frame.locator(".df-viewer img")).toHaveAttribute("alt", "a.png");
  await button(frame, "Next").click();
  await expect(frame.locator(".df-viewer img")).toHaveAttribute("alt", "b.png");
  await page.keyboard.press("Escape");
  await expect(frame.locator(".df-viewer")).toHaveCount(0);
});

test("the audio and video starters play local bytes in a static published post", async ({ app }) => {
  const page = await app.newPage(await app.createAccount("mplay"));
  const video = await readFile(new URL("./media-fixtures/silent.webm", import.meta.url), "base64");
  // Half a second of unsigned 8-bit PCM silence.
  const header = Buffer.from("52494646c40f000057415645666d74201000000001000100401f0000401f00000100080064617461a00f0000", "hex");
  const audio = Buffer.concat([header, Buffer.alloc(4000, 128)]).toString("base64");
  for (const [file, type, plugin, bytes] of [
    ["sample.webm", "video/webm", "Видео", video],
    ["sample.wav", "audio/wav", "Аудио", audio],
  ]) {
    await files(page.locator("#post-content"), "drop", [file], bytes, type);
    await button(page.locator(".plugin-library"), plugin).click();
    await button(page, "Apply").click();
    await button(page, "Post").click();
    const card = page.locator(".post-card").first();
    const frame = card.frameLocator("iframe");
    const player = frame.locator(type.split("/")[0]);
    await expect(frame.locator(".df-player")).toBeVisible();
    if (type === "video/webm") await expect(player).toBeVisible();
    expect(await player.evaluate(el => [el.controls, typeof globalThis.plugin])).toEqual([false, "undefined"]);
    await button(frame, "Playback speed").click();
    await expect(card.locator(".speed-popup")).toBeVisible();
    await button(page, "1.5×").click();
    await expect(player).toHaveJSProperty("playbackRate", 1.5);
    await expect(card.locator(".plugin-layer[data-mode]")).toHaveCount(0);
    const volume = card.getByRole("slider", { name: "Volume" });
    await button(frame, "Mute").hover();
    await expect(volume).toHaveAttribute("aria-orientation", "vertical");
    await volume.click();
    await expect(player).toHaveJSProperty("volume", 0.5);
    await expect(card.locator(".volume-popup output")).toHaveText("50%");
    await volume.press("ArrowUp");
    await expect(player).toHaveJSProperty("volume", 0.51);
    await button(frame, "Mute").click();
    await expect(player).toHaveJSProperty("muted", true);
    await expect(volume).toHaveValue("0");
    await button(frame, "Unmute").click();
    await expect(player).toHaveJSProperty("muted", false);
    await expect(volume).toHaveValue("51");
    await page.mouse.move(1, 1);
    await expect(volume).toHaveCount(0);
    if (type === "video/webm") {
      await player.evaluate(el => { el.currentTime = 0.1; });
      await button(frame, "Expand").click();
      await expect(card.locator('[data-mode="expanded"]')).toBeVisible();
      await expect(player).toHaveJSProperty("volume", 0.51);
      await expect(frame.locator(".df-player")).toHaveClass(/df-active/);
      await button(frame, "Mute").hover();
      await expect(volume).toHaveValue("51");
      await volume.press("ArrowDown");
      await expect(player).toHaveJSProperty("volume", 0.5);
      await button(frame, "Playback speed").click();
      await button(page, "0.75×").click();
      await card.locator(".plugin-layer-close").click();
      await expect(player).toHaveJSProperty("playbackRate", 0.75);
      await expect(player).toHaveJSProperty("volume", 0.5);
      expect(await player.evaluate(el => el.currentTime)).toBeCloseTo(0.1);
    }
    await button(frame, "Play").click();
    await expect.poll(() => player.evaluate(el => el.currentTime)).toBeGreaterThan(0.1);
  }
});

async function sendVideo(page) {
  const video = await readFile(new URL("./media-fixtures/silent.webm", import.meta.url), "base64");
  await showChats(page);
  await openChat(page, "Saved Messages");
  await files(composer(page), "drop", ["sample.webm"], video, "video/webm");
  await button(page.locator(".plugin-library"), "Видео").click();
  await button(page, "Apply").click();
  await button(page, "Send").click();
  const message = messages(page).first();
  const frame = message.frameLocator("iframe");
  const viewport = message.locator(".plugin-viewport");
  await expect.poll(() => frame.locator("video").evaluate(el => el.videoWidth)).toBeGreaterThan(0);
  return { message, frame, viewport };
}

test("a single video in chat fills the available width without a redundant scrollbar", async ({ app }) => {
  const page = await app.newPage(await app.createAccount("mfit"));
  const { frame, viewport } = await sendVideo(page);
  const player = frame.locator("video");
  async function layout() {
    return player.evaluate(el => {
      const root = document.documentElement;
      return {
        gutter: innerWidth - root.clientWidth,
        overflow: root.scrollHeight - root.clientHeight,
        controlsVisible: document.querySelector(".df-bar").getBoundingClientRect().bottom <= innerHeight,
        fits: Math.ceil(document.body.getBoundingClientRect().height) === innerHeight,
        width: innerWidth,
        fillsPlayer: el.clientWidth === el.parentElement.clientWidth,
      };
    });
  }
  async function expectFit() {
    const box = await viewport.boundingBox();
    await expect.poll(layout).toEqual({
      gutter: 0, overflow: 0, controlsVisible: true, fits: true, width: Math.round(box.width), fillsPlayer: true,
    });
  }
  for (const width of [1280, 320, 443, 1280]) {
    await page.setViewportSize({ width, height: 850 });
    await expectFit();
  }
  await button(frame, "Expand").click();
  await page.locator(".message .plugin-layer-close").click();
  await expectFit();

  // A document can also have real content below the player.
  await player.evaluate(() => {
    const extra = document.createElement("section");
    extra.style.height = "500px";
    document.body.append(extra);
  });
  await expect.poll(async () => (await layout()).overflow).toBeGreaterThan(0);
  await player.hover();
  await page.mouse.wheel(0, 200);
  await expect.poll(() => player.evaluate(() => window.scrollY)).toBeGreaterThan(0);
  await player.evaluate(() => document.querySelector("section").remove());
  await expectFit();
});

test("touch speed and volume menus fit the mobile viewport and preserve playback settings", async ({ app }) => {
  const page = await app.newPage(await app.createAccount("mphone"), {
    viewport: { width: 360, height: 720 }, isMobile: true, hasTouch: true, deviceScaleFactor: 3,
  });
  const { message, frame, viewport } = await sendVideo(page);
  async function tap(name) {
    const point = await button(frame, name).evaluate(el => {
      const { x, y, width, height } = el.getBoundingClientRect();
      return { x: x + width / 2, y: y + height / 2 };
    });
    const box = await viewport.boundingBox();
    await page.touchscreen.tap(box.x + point.x, box.y + point.y);
  }
  await expect(button(frame, "Playback speed")).toBeVisible();
  const inline = await viewport.boundingBox();
  await tap("Mute");
  const volume = page.getByRole("slider", { name: "Volume" });
  const videoElement = frame.locator("video");
  await expect(volume).toHaveAttribute("aria-orientation", "horizontal");
  await expect(videoElement).toHaveJSProperty("muted", false);
  await volume.tap();
  await expect(videoElement).toHaveJSProperty("volume", 0.5);
  await button(page, "Mute").tap();
  await expect(videoElement).toHaveJSProperty("muted", true);
  await button(page, "Unmute").tap();
  await expect(volume).toHaveValue("50");
  await page.touchscreen.tap(1, 1);
  await expect(volume).toHaveCount(0);
  await tap("Playback speed");
  await expect(button(page, "2×")).toBeVisible();
  expect(await viewport.boundingBox()).toEqual(inline);
  const popup = await message.locator(".speed-popup").boundingBox();
  expect(popup.height).toBe(330);
  expect(popup.x + popup.width).toBeLessThan(360);
  expect(popup.y + popup.height).toBeLessThan(720);
  await button(page, "2×").tap();
  await expect(frame.locator("video")).toHaveJSProperty("playbackRate", 2);
  await tap("Expand");
  await expect(message.locator('[data-mode="expanded"]')).toBeVisible();
  await page.setViewportSize({ width: 720, height: 360 });
  await expect.poll(async () => (await viewport.boundingBox()).width).toBeGreaterThan(640);
  await expect.poll(() => frame.locator("video").evaluate(el => el.clientWidth)).toBeGreaterThan(640);
  await tap("Mute");
  await expect(volume).toHaveValue("50");
  await button(page, "Mute").tap();
  await page.touchscreen.tap(1, 1);
  await expect(volume).toHaveCount(0);
  await tap("Playback speed");
  await expect(button(page, "1.25×")).toBeVisible();
  await button(page, "1.25×").tap();
  await expect(frame.locator("video")).toHaveJSProperty("playbackRate", 1.25);
  await message.locator(".plugin-layer-close").tap();
  await expect(videoElement).toHaveJSProperty("muted", true);
  await expect(videoElement).toHaveJSProperty("volume", 0.5);
  await expect(frame.locator("video")).toHaveJSProperty("playbackRate", 1.25);
});

test("chat ciphertext stays scoped, reusable and downloadable after a reload", async ({ app }) => {
  const alice = await app.createAccount("mfrom");
  const bob = await app.createAccount("mto");
  const sender = await app.newPage(alice);
  const reader = await app.newPage(bob);
  const outsider = await app.newPage(await app.createAccount("mout"));
  await createDirectChat(sender, bob);
  const bytes = Buffer.from("private file " + randomUUID());
  const name = "private.txt";
  async function send() {
    await files(composer(sender), "drop", [name], bytes.toString("base64"), "text/plain");
    await button(sender.locator(".plugin-library"), "Файл").click();
    await button(sender, "Apply").click();
    await button(sender, "Send").click();
  }
  const upload = sender.waitForResponse(r => r.url().includes("/api/media/resources?") && r.request().method() === "POST");
  await send();
  const response = await upload;
  const { id } = await response.json();
  const scope = new URL(response.url()).search;
  const path = "/api/media/resources/" + id;
  await expect(messages(sender)).toHaveCount(1);
  const headers = await auth(reader);
  const stored = await reader.request.get(path + scope, { headers });
  expect(stored.status()).toBe(200);
  const ciphertext = await stored.body();
  expect(ciphertext.length).toBe(bytes.length + 16);
  expect(ciphertext.includes(bytes)).toBe(false);
  expect((await reader.request.get(path, { headers })).status()).toBe(404);
  expect((await outsider.request.get(path + scope, { headers: await auth(outsider) })).status()).toBe(404);
  await showChats(reader);
  await openChat(reader, alice.username);
  await reloadSignedIn(reader);
  await showChats(reader);
  await openChat(reader, alice.username);
  const link = messages(reader).first().frameLocator("iframe").locator("a");
  await expect(link).toContainText(name);
  await link.click();
  const download = reader.waitForEvent("download");
  await button(reader.locator("dialog"), "Download").click();
  expect(await readFile(await (await download).path())).toEqual(bytes);
  const reuse = sender.waitForResponse(r => r.url().includes(path + "/reuse"));
  await send();
  expect((await reuse).status()).toBe(200);
  await expect(messages(sender)).toHaveCount(2);
  for (const count of [1, 0]) {
    await messages(sender).first().locator(".message-meta").click({ button: "right" });
    await button(sender, "Delete for everyone").click();
    await expect(messages(sender)).toHaveCount(count);
    expect((await reader.request.get(path + scope, { headers })).status()).toBe(count ? 200 : 404);
  }
});

test("only a published asset is reusable and every document owns one independent link", async ({ app, request }) => {
  const author = await app.newPage(await app.createAccount("masset"));
  const other = await app.newPage(await app.createAccount("mshare"));
  const headers = await auth(author);
  const reader = await auth(other);
  const data = Buffer.from(randomUUID());
  const result = await request.post("/api/media/resources", { headers, data });
  const { id } = await result.json();
  const path = "/api/media/resources/" + id;
  const get = () => request.get(path, { headers: reader });
  expect((await get()).status()).toBe(404);
  const entry = { ref: randomUUID(), id, name: "test.txt", type: "text/plain", size: data.length };
  const doc = { version: 1, html: '<a href="media:' + entry.ref + '">Test</a>', css: "", js: "", preview: "Test" };
  const post = () => request.post("/api/posts", {
    headers: reader, data: { document: { ...doc, media: [entry, { ...entry, ref: randomUUID() }] } },
  });
  expect((await post()).status()).toBe(404);
  const release = await request.post("/api/plugins", {
    headers, data: { name: "Test", release: true, stable: true,
      source: { kind: "Block", html: doc.html, css: "", js: "", resources: ["media:" + JSON.stringify(entry)] } },
  });
  expect(release.status()).toBe(200);
  expect(await (await get()).body()).toEqual(data);
  const copy = await post();
  expect(copy.status()).toBe(200);
  const plugin = await release.json();
  expect((await request.delete("/api/plugins/" + plugin, { headers })).ok()).toBe(true);
  expect(await (await get()).body()).toEqual(data);
  expect((await request.delete("/api/posts/" + (await copy.json()).id, { headers: reader })).ok()).toBe(true);
  expect((await get()).status()).toBe(404);
});
