import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import {
  composer, createDirectChat, expect, message, messages, openChat,
  reloadSignedIn, showChats, test,
} from "./fixtures.js";

async function openPair(app) {
  const [alice, bob] = await Promise.all([app.createAccount("visual"), app.createAccount("viewer")]);
  const [sender, viewer] = await Promise.all([app.newPage(alice), app.newPage(bob)]);
  await createDirectChat(sender, bob);
  await showChats(viewer);
  await openChat(viewer, alice.username);
  return { alice, sender, viewer };
}

async function selectDraft(page) {
  await composer(page).press("ControlOrMeta+a");
  await expect(page.locator("#fmt-menu")).toBeVisible();
}

async function applyFormat(page, title) {
  await selectDraft(page);
  await page.locator("#fmt-menu").getByTitle(title, { exact: true }).click();
}

async function clickSend(page) {
  await page.getByRole("button", { name: "Send", exact: true }).click();
}

async function chooseAttachments(page, action, files) {
  await page.getByTitle("Attach", { exact: true }).click();
  await expect(page.locator("#attach-menu")).toBeVisible();
  const [chooser] = await Promise.all([
    page.waitForEvent("filechooser"),
    page.locator("#attach-menu").getByRole("button", { name: action }).click(),
  ]);
  await chooser.setFiles(files);
  await expect(page.locator("#attach-menu")).toBeHidden();
}

async function imageAsset(page, name, color, width, height) {
  const data = await page.evaluate(({ color, width, height }) => {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, width, height);
    return canvas.toDataURL("image/png").split(",")[1];
  }, { color, width, height });
  return { name, mimeType: "image/png", buffer: Buffer.from(data, "base64") };
}

async function expectLoadedImage(locator, width) {
  await expect(locator).toBeVisible();
  await expect(locator).toHaveJSProperty("naturalWidth", width);
}

test("the formatting toolbar can clear styles and preserves styled text after reload", async ({ app }) => {
  const { sender, viewer, alice } = await openPair(app);
  const text = "Readable rich text";
  await composer(sender).fill(text);
  await applyFormat(sender, "Bold");
  await expect(composer(sender).locator('[data-style="bold"]')).toHaveText(text);
  await applyFormat(sender, "Clear styles");
  await expect(composer(sender).locator('[data-style="bold"]')).toHaveCount(0);

  await applyFormat(sender, "Bold");
  await applyFormat(sender, "Underline");
  await applyFormat(sender, "Strikethrough");
  await applyFormat(sender, "Monospace");
  await selectDraft(sender);
  await sender.locator("#fmt-menu").getByTitle("Color", { exact: true }).click();
  const swatch = sender.locator('#fmt-subpanel [data-color]:not([data-color="custom"])').nth(3);
  const swatchColor = await swatch.evaluate((element) => getComputedStyle(element).backgroundColor);
  await swatch.click();
  await selectDraft(sender);
  await sender.locator("#fmt-menu").getByTitle("Font & Size", { exact: true }).click();
  await sender.locator('#fmt-subpanel [data-size="lg"]').click();
  await clickSend(sender);

  const body = message(viewer, text).locator(".message-text");
  const styled = body.locator("code.text-mono");
  await expect(body.locator("strong")).toHaveCSS("font-weight", "700");
  await expect(body.locator("s")).toHaveCSS("text-decoration-line", "line-through");
  await expect(body.locator("u")).toHaveCSS("text-decoration-line", "underline");
  await expect(styled).toHaveCSS("color", swatchColor);
  await expect.poll(async () => {
    const normal = await body.evaluate((element) => parseFloat(getComputedStyle(element).fontSize));
    const result = await body.locator('[style*="font-size"]').evaluate((element) =>
      parseFloat(getComputedStyle(element).fontSize)
    );
    return result / normal;
  }).toBeCloseTo(1.3, 1);

  await reloadSignedIn(viewer);
  await showChats(viewer);
  await openChat(viewer, alice.username);
  await expect(body).toHaveText(text);
  await expect(styled).toHaveCSS("color", swatchColor);
});

test("wave, rainbow and typewriter animate the actual glyphs and preserve text", async ({ app }) => {
  const { sender, viewer, alice } = await openPair(app);
  const text = "Animated letters";
  await composer(sender).fill(text);
  await applyFormat(sender, "Wave");
  await applyFormat(sender, "Rainbow");
  await applyFormat(sender, "Typewriter");
  await clickSend(sender);

  const span = messages(viewer).locator(".text-wave-rainbow-type");
  const characters = span.locator(":scope > span");
  await expect(span).toHaveText(text);
  await expect(characters).toHaveCount([...text.replaceAll(" ", "")].length);
  await expect(characters.first()).toHaveCSS("animation-name", /charWave.*rainbowColor.*typeReveal/);
  const firstDelay = await characters.first().evaluate((element) => parseFloat(element.style.getPropertyValue("--type-delay")));
  const lastDelay = await characters.last().evaluate((element) => parseFloat(element.style.getPropertyValue("--type-delay")));
  expect(lastDelay).toBeGreaterThan(firstDelay);
  await expect(characters.last()).toHaveCSS("opacity", "1");

  const firstAnimationTime = () => characters.first().evaluate((element) =>
    element.getAnimations().find((animation) => animation.animationName === "charWave")?.currentTime ?? 0
  );
  const start = await firstAnimationTime();
  await expect.poll(firstAnimationTime).toBeGreaterThan(start);

  await reloadSignedIn(viewer);
  await showChats(viewer);
  await openChat(viewer, alice.username);
  await expect(span).toHaveText(text);
  await expect(characters.first()).toHaveCSS("animation-name", /charWave.*rainbowColor.*typeReveal/);
});

test("emoji picker search and shortcode produce rendered emoji on the other device", async ({ app }) => {
  const { sender, viewer } = await openPair(app);
  await sender.getByTitle("Emoji", { exact: true }).click();
  const dock = sender.locator("#emoji-dock");
  await expect(dock).toBeInViewport({ ratio: 1 });
  await dock.locator("#emoji-search").fill("©️");
  await expectLoadedImage(dock.locator('[data-emoji="©️"] img'), 64);
  await dock.locator("#emoji-search").fill("grinning");
  const choice = dock.locator('[data-emoji="😀"]');
  await expect(choice).toBeVisible();
  await choice.click();
  await expect(composer(sender).locator('img[alt="😀"]')).toBeVisible();

  await sender.getByTitle("Emoji", { exact: true }).click();
  await expect(dock).toBeHidden();
  await composer(sender).press("End");
  await composer(sender).pressSequentially(" :smile: ");
  await expect(composer(sender).locator("img.emoji")).toHaveCount(2);
  await clickSend(sender);

  const emoji = messages(viewer).locator(".message-text img.emoji");
  await expect(emoji).toHaveCount(2);
  await expect(emoji.first()).toHaveAttribute("alt", "😀");
  await expect(emoji.last()).toHaveAttribute("alt", "😄");
  await expectLoadedImage(emoji.first(), 64);
  await expectLoadedImage(emoji.last(), 64);
});

test("attachment tray, single image, tiled gallery and lightbox work with stored media", async ({ app }) => {
  const { sender, viewer, alice } = await openPair(app);
  const [landscape, portrait] = await Promise.all([
    imageAsset(sender, "landscape.png", "#a24a4a", 160, 90),
    imageAsset(sender, "portrait.png", "#426ea8", 90, 160),
  ]);

  await chooseAttachments(sender, /Photo \/ Video/, landscape);
  await expect(sender.locator("#pending-tray .pending-thumb-img")).toBeVisible();
  await sender.locator("#pending-tray .pending-remove").click();
  await expect(sender.locator("#pending-tray")).toBeHidden();
  await clickSend(sender);
  await expect(messages(sender)).toHaveCount(0);

  await chooseAttachments(sender, /Photo \/ Video/, landscape);
  await expect(sender.locator("#pending-tray .pending-att")).toHaveCount(1);
  await clickSend(sender);
  await expectLoadedImage(viewer.getByAltText("landscape.png", { exact: true }), 160);
  await expect(viewer.locator(".msg-media-wrap")).toHaveClass(/media-loaded/);
  await viewer.getByAltText("landscape.png", { exact: true }).click();
  await expect(viewer.locator("#lightbox")).toBeVisible();
  await expect(viewer.locator("#lightbox").getByTitle("Previous")).toBeHidden();
  await expectLoadedImage(viewer.locator("#lb-stage .lb-img"), 160);
  await viewer.keyboard.press("Escape");
  await expect(viewer.locator("#lightbox")).toBeHidden();

  await chooseAttachments(sender, /Photo \/ Video/, [landscape, portrait]);
  await expect(sender.locator("#pending-tray .pending-att")).toHaveCount(2);
  await composer(sender).fill("Gallery caption");
  await clickSend(sender);
  const gallery = viewer.locator(".msg-gallery");
  const tiles = gallery.locator(".gallery-tile");
  await expect(tiles).toHaveCount(2);
  await expectLoadedImage(tiles.nth(0).locator("img"), 160);
  await expectLoadedImage(tiles.nth(1).locator("img"), 90);
  await expect(viewer.locator(".msg-gallery-caption")).toHaveText("Gallery caption");
  await expect.poll(() => gallery.evaluate((element) =>
    [...element.querySelectorAll(".gallery-tile")].every((tile) => {
      const parent = element.getBoundingClientRect();
      const rect = tile.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0 && rect.left >= parent.left - 1 && rect.right <= parent.right + 1;
    })
  )).toBe(true);

  await tiles.first().click();
  await expect(viewer.locator("#lb-counter")).toHaveText("1 / 2");
  await viewer.keyboard.press("ArrowRight");
  await expect(viewer.locator("#lb-counter")).toHaveText("2 / 2");
  await expectLoadedImage(viewer.locator("#lb-stage .lb-img"), 90);
  await viewer.locator("#lightbox").getByTitle("Previous").click();
  await expect(viewer.locator("#lb-counter")).toHaveText("1 / 2");
  await viewer.locator("#lightbox").getByTitle("Close").click();
  await expect(viewer.locator("#lightbox")).toBeHidden();

  await reloadSignedIn(viewer);
  await showChats(viewer);
  await openChat(viewer, alice.username);
  await expect(tiles).toHaveCount(2);
  await expectLoadedImage(tiles.last().locator("img"), 90);
});

test("a silent clip plays in the chat and opens with video controls", async ({ app }) => {
  const { sender, viewer } = await openPair(app);
  const clip = fileURLToPath(new URL("./media-fixtures/silent.webm", import.meta.url));
  await chooseAttachments(sender, /Photo \/ Video/, clip);
  await expect(sender.locator("#pending-tray .pending-att")).toHaveCount(1);
  await clickSend(sender);

  const preview = viewer.locator(".msg-media-wrap video");
  await expect(preview).toBeVisible();
  await expect(preview).toHaveJSProperty("videoWidth", 64);
  await expect(preview).toHaveJSProperty("loop", true);
  await expect(preview).toHaveJSProperty("muted", true);
  await expect.poll(() => preview.evaluate((element) => element.currentTime)).toBeGreaterThan(0);
  await preview.click();
  const player = viewer.locator("#lb-stage video");
  await expect(player).toBeVisible();
  await expect(player).toHaveJSProperty("controls", true);
  await expect(player).toHaveJSProperty("videoWidth", 64);
  // The dialog unmounts on close. Check the original video even after removal.
  const video = await player.evaluateHandle(element => element);
  await viewer.keyboard.press("Escape");
  await expect(viewer.locator("#lightbox")).toBeHidden();
  await expect.poll(() => video.evaluate(element => element.paused)).toBe(true);
  await video.dispose();
});

test("video with sound stays a preview until the viewer opens the player", async ({ app }) => {
  const { sender, viewer } = await openPair(app);
  const clip = fileURLToPath(new URL("./media-fixtures/with-sound.webm", import.meta.url));
  await chooseAttachments(sender, /Photo \/ Video/, clip);
  await expect(sender.locator("#pending-tray .pending-att")).toHaveCount(1);
  await clickSend(sender);

  const preview = viewer.locator(".msg-video-wrap");
  await expect(preview.locator(".msg-video-play")).toBeVisible();
  await expect(preview.locator("video")).toHaveCount(0);
  await preview.click();
  const player = viewer.locator("#lb-stage video");
  await expect(player).toHaveJSProperty("controls", true);
  await expect(player).toHaveJSProperty("videoWidth", 64);
  await expect(player).toHaveJSProperty("muted", false);
});

test("file card keeps the original title and downloads the original bytes", async ({ app }) => {
  const { sender, viewer, alice } = await openPair(app);
  const file = {
    name: "заметки.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("Diffract file fixture\nThree lines\nПривет!\n", "utf8"),
  };
  await chooseAttachments(sender, /File/, file);
  await expect(sender.locator(".pending-att-name")).toHaveText(file.name);
  await clickSend(sender);

  const card = viewer.locator(".msg-file");
  await expect(card).toBeVisible();
  await expect(card.locator(".msg-file-name")).toHaveText(file.name);
  await expect(card.locator(".msg-file-size")).toContainText(String(file.buffer.length));
  await expect(card.locator(".msg-file-icon")).toHaveText("TXT");

  await reloadSignedIn(viewer);
  await showChats(viewer);
  await openChat(viewer, alice.username);
  const [download] = await Promise.all([viewer.waitForEvent("download"), card.click()]);
  expect(download.suggestedFilename()).toBe(file.name);
  expect(await readFile(await download.path())).toEqual(file.buffer);
});

test("a narrow viewport keeps the composer, media and lightbox controls inside the viewport", async ({ app }) => {
  const [alice, bob] = await Promise.all([app.createAccount("desktop"), app.createAccount("mobile")]);
  const [sender, viewer] = await Promise.all([
    app.newPage(alice),
    app.newPage(bob, { viewport: { width: 390, height: 820 }, isMobile: true, hasTouch: true }),
  ]);
  await createDirectChat(sender, bob);
  await showChats(viewer);
  await openChat(viewer, alice.username);

  const withinViewport = async (control) => {
    await expect(control).toBeVisible();
    await expect.poll(() => control.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return rect.width > 0 && rect.left >= 0 && rect.right <= window.innerWidth;
    })).toBe(true);
  };
  await withinViewport(composer(viewer));
  await withinViewport(viewer.getByTitle("Attach", { exact: true }));
  await withinViewport(viewer.getByTitle("Emoji", { exact: true }));
  await withinViewport(viewer.getByRole("button", { name: "Send", exact: true }));

  const image = await imageAsset(sender, "mobile.png", "#a24a4a", 160, 90);
  await chooseAttachments(sender, /Photo \/ Video/, image);
  await expect(sender.locator("#pending-tray .pending-att")).toHaveCount(1);
  await clickSend(sender);
  const preview = viewer.getByAltText("mobile.png", { exact: true });
  await expectLoadedImage(preview, 160);
  await withinViewport(preview);
  await preview.click();
  const close = viewer.locator("#lightbox").getByTitle("Close");
  await withinViewport(close);
  await close.tap();
  await expect(viewer.locator("#lightbox")).toBeHidden();

  await composer(viewer).fill("Sent on a narrow device");
  await clickSend(viewer);
  await expect(message(sender, "Sent on a narrow device")).toBeVisible();
});
