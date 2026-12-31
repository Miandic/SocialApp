import { composer, expect, messages, openChat, openEditorLibrary, showChats, test } from "./fixtures.js";

const button = (page, name) => page.getByRole("button", { name, exact: true });
const narrow = { viewport: { width: 360, height: 760 }, isMobile: true, hasTouch: true };
const portrait = { ...narrow, viewport: { width: 443, height: 992 } };

async function expectCodeFits(page, minimum = 120) {
  const area = await page.locator(".document-code").boundingBox();
  const editor = await page.locator(".document-code .cm-editor").boundingBox();
  expect(editor.height).toBeCloseTo(area.height, 0);
  expect(editor.height).toBeGreaterThanOrEqual(minimum);
}

async function expectCompactEditor(page) {
  const workspace = page.locator(".document-workspace");
  await expect(workspace).toBeInViewport({ ratio: 1 });
  expect((await workspace.boundingBox()).height).toBeLessThan(page.viewportSize().height / 2);
  await expectCodeFits(page);
}

async function expectAbove(top, bottom) {
  const upper = await top.boundingBox();
  const lower = await bottom.boundingBox();
  expect(upper.y + upper.height).toBeLessThanOrEqual(lower.y + 1);
}

async function openSheet(page) {
  await expect(button(page, "Code editor")).toBeInViewport({ ratio: 1 });
  await openEditorLibrary(page, { touch: true });
  await expect(button(page, "Code editor")).toBeHidden();
  await expect(page.locator(".document-code")).toBeInViewport();
  await expect(page.locator(".cm-content")).toBeVisible();
  await expect(page.locator(".plugin-library")).toBeInViewport();
  await expect(page.locator(".plugin-library").getByRole("tab", { name: "Plugins" })).toHaveAttribute("aria-selected", "true");
  await expect(button(page, "Added")).toBeInViewport();
}

async function savedPage(app, name, options = portrait) {
  const page = await app.newPage(await app.createAccount(name), options);
  await showChats(page);
  await openChat(page, "Saved Messages");
  return page;
}

test("phone preview opens above compact code and stays live across tabs and resizing", async ({ app }) => {
  const page = await savedPage(app, "compact");
  await openSheet(page);
  const code = page.locator(".cm-content");
  await expect(code).toBeFocused();
  await page.keyboard.type("ab");
  await expect(code).toHaveText("ab");
  await expect(page.locator(".plugin-library")).toBeInViewport();
  await button(page, "Plugins").tap();
  await expect(code).toHaveText("ab");
  await code.press("ControlOrMeta+a");
  await page.keyboard.insertText("<b>ab</b>");
  await expectCompactEditor(page);
  const editor = page.locator(".document-code");
  const initial = await editor.boundingBox();
  await button(page, "Preview").tap();
  const preview = page.locator(".document-preview");
  const output = preview.frameLocator('iframe[title="Preview"]').locator("b");
  await expect(output).toHaveText("ab");
  await expect(preview).toBeInViewport({ ratio: 1 });
  await expectAbove(preview, editor);
  expect((await editor.boundingBox()).height).toBeGreaterThanOrEqual(initial.height - 1);
  for (const name of ["CSS", "JavaScript", "HTML"]) {
    const tab = page.getByRole("tab", { name, exact: true });
    await tab.tap();
    await expect(tab).toHaveAttribute("aria-selected", "true");
    await expect(code).toHaveAttribute("aria-label", name);
    await expect(output).toBeVisible();
  }
  await code.press("Home");
  for (let i = 0; i < 4; i++) await code.press("ArrowRight");
  await button(page, "Expand editor").tap();
  await expect(code).toHaveText("<b>ab</b>");
  expect((await editor.boundingBox()).height).toBeGreaterThan(initial.height);
  await expect(code).toBeFocused();
  await page.keyboard.press("x");
  await expect(output).toHaveText("axb");
  await button(page, "Collapse editor").tap();
  await expect(code).toHaveText("<b>axb</b>");
  expect((await editor.boundingBox()).height).toBeCloseTo(initial.height, 0);
  await expect(code).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("y");
  await expect(code).toHaveText("<b>ayxb</b>");
  await code.press("ControlOrMeta+z");
  await expect(code).toHaveText("<b>axb</b>");
  await code.press("ControlOrMeta+z");
  await expect(output).toHaveText("ab");
  await expect(messages(page)).toHaveCount(0);
});

async function checkKeyboardViewport(page, top) {
  await openSheet(page);
  await button(page, "Plugins").tap();
  await page.keyboard.type("test");
  await page.getByRole("tab", { name: "JavaScript" }).tap();
  await page.keyboard.insertText("// line\n".repeat(40) + "// last");
  await button(page, "Preview").tap();
  await expect(page.frameLocator('iframe[title="Preview"]').locator("body")).toHaveText("test");

  // Unlike setViewportSize, this keeps the layout viewport at 443 x 992.
  const height = 320;
  await page.evaluate(({ top, height }) => {
    Object.defineProperties(window.visualViewport, {
      height: { value: height, configurable: true },
      offsetTop: { value: top, configurable: true },
    });
    window.visualViewport.dispatchEvent(new Event("resize"));
  }, { top, height });

  const last = page.locator(".cm-line").last();
  for (const action of [null, "Expand editor", "Collapse editor"]) {
    if (action) await button(page, action).tap();
    await expect.poll(async () => {
      const code = await page.locator(".document-code").boundingBox();
      const line = await last.boundingBox();
      const preview = await page.locator(".document-preview").boundingBox();
      return preview.y >= top && code.y + code.height <= top + height + 1 &&
        line.y >= code.y && line.y + line.height <= code.y + code.height + 1;
    }).toBe(true);
    await page.keyboard.press("x");
  }
  await expect(last).toHaveText("// lastxxx");
}

test("the keyboard can shrink and pan the chat viewport without hiding the last JS line", async ({ app }) => {
  await checkKeyboardViewport(await savedPage(app, "keyboard"), 120);
});

test("the last JS line in a post stays above the keyboard even in an empty feed", async ({ app }) => {
  const page = await app.newPage(await app.createAccount("postkeys"), portrait);
  await checkKeyboardViewport(page, 0);
});

// An iframe can be larger than its visible area. Measure after ancestor clipping,
// in the same CSS pixels used for the top-level touch event.
function visibleFrame(frame) {
  return frame.evaluate((element) => new Promise((resolve) => {
    const observer = new IntersectionObserver(([entry]) => {
      observer.disconnect();
      resolve(entry.intersectionRect.toJSON());
    });
    observer.observe(element);
  }));
}

async function checkCounter(page, title, caption) {
  const frame = page.locator(`iframe[title="${title}"]`);
  const counter = frame.contentFrame().getByRole("button");
  await expect(counter).toHaveText(caption + " 0");
  // The sandbox reports its height asynchronously after loading and after each edit.
  let visible, rect;
  await expect(async () => {
    visible = await visibleFrame(frame);
    const inside = await counter.evaluate((element) => ({
      width: innerWidth,
      height: innerHeight,
      button: element.getBoundingClientRect().toJSON(),
    }));
    expect(inside.width).toBeGreaterThanOrEqual(visible.width - 1);
    expect(inside.width).toBeLessThanOrEqual(visible.width + 1);
    expect(inside.height).toBeGreaterThanOrEqual(visible.height - 1);
    expect(inside.height).toBeLessThanOrEqual(visible.height + 1);
    rect = inside.button;
    expect(rect.top).toBeGreaterThanOrEqual(0);
    expect(rect.bottom).toBeLessThanOrEqual(inside.height);
  }).toPass({ timeout: 8000 });
  await page.touchscreen.tap(visible.left + rect.left + rect.width / 2, visible.top + rect.bottom - 3);
  await expect(counter).toHaveText(caption + " 1");
  return visible;
}

// Chrome can report a clipped intersection inside an isolated frame even when
// the glyphs are painted in full. Check the actual pixels below the old cutoff.
async function expectRainbowText(frame) {
  await expect(frame.contentFrame().locator("body")).toHaveText("asd");
  const { x, y, height } = await visibleFrame(frame);
  const page = frame.page();
  await expect.poll(async () => {
    const png = await page.screenshot({ clip: { x, y: y + height / 2, width: 40, height: 8 } });
    return page.evaluate(async (bytes) => {
      const image = await createImageBitmap(new Blob([new Uint8Array(bytes)], { type: "image/png" }));
      const ctx = new OffscreenCanvas(image.width, image.height).getContext("2d");
      ctx.drawImage(image, 0, 0);
      const pixels = ctx.getImageData(0, 0, image.width, image.height).data;
      return pixels.some((channel, index) => index % 4 !== 3 && channel > 128);
    }, [...png]);
  }).toBe(true);
}

test("rainbow preview starts at the displayed width and survives density changes", async ({ app }) => {
  const page = await savedPage(app, "rainbow", { ...portrait, deviceScaleFactor: 2 });
  await composer(page).fill("asd");
  await composer(page).press("ControlOrMeta+a");
  await openSheet(page);
  await button(page, "Added").tap();
  await button(page.locator(".plugin-grid"), "Радуга").tap();
  await expectRainbowText(page.locator('iframe[title="Sample"]'));
  await button(page, "Apply").tap();
  await page.getByRole("tab", { name: "JavaScript" }).tap();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.insertText("\ndocument.body.dataset.startWidth = innerWidth;");
  await button(page, "Preview").tap();
  const preview = page.locator('iframe[title="Preview"]');
  const body = preview.contentFrame().locator("body");
  await expectRainbowText(preview);
  const visible = await visibleFrame(preview);
  expect(Math.abs(Number(await body.getAttribute("data-start-width")) - visible.width)).toBeLessThanOrEqual(1);

  const session = await page.context().newCDPSession(page);
  for (const deviceScaleFactor of [3, 1]) {
    await session.send("Emulation.setDeviceMetricsOverride", {
      ...portrait.viewport, deviceScaleFactor, mobile: true,
    });
    await expect.poll(() => body.evaluate(() => [devicePixelRatio, innerWidth, innerHeight]))
      .toEqual([deviceScaleFactor, Math.round(visible.width), Math.round(visible.height)]);
  }
});

for (const deviceScaleFactor of [1, 2, 3]) {
  test(`phone counter fits above settings and responds in preview at DPR ${deviceScaleFactor}`, async ({ app }) => {
    const page = await savedPage(app, "counter", { ...portrait, deviceScaleFactor });
    await openSheet(page);
    await button(page, "Added").tap();
    await button(page.locator(".plugin-grid"), "Локальный счётчик").tap();
    const heading = page.getByRole("heading", { name: "Локальный счётчик", exact: true });
    const caption = "Нравится эта публикация ".repeat(4).trim();
    for (const text of ["Нравится", caption]) {
      if (text === caption) await page.getByLabel("Текст", { exact: true }).fill(text);
      const sample = await checkCounter(page, "Sample", text);
      await expect(heading).toBeInViewport({ ratio: 1 });
      expect(sample.bottom).toBeLessThanOrEqual((await heading.boundingBox()).y + 1);
    }
    await button(page, "Apply").tap();
    await expect(page.locator(".plugin-library")).toBeHidden();
    await expect(page.locator(".cm-content")).toContainText("Нравится эта публикация");
    await expectCompactEditor(page);
    await button(page, "Preview").tap();
    await checkCounter(page, "Preview", caption);
    await expect(messages(page)).toHaveCount(0);
  });
}

test("phone editor keeps selection, history and the quick draft through rotation and Back", async ({ app }) => {
  const page = await savedPage(app, "rotate", narrow);
  await composer(page).fill("original");
  await composer(page).press("ControlOrMeta+a");
  await openSheet(page);
  await button(page, "Plugins").tap();
  const code = page.locator(".cm-content");
  await expect(code).toBeFocused();
  await expectCodeFits(page);
  await page.keyboard.insertText("changed");
  await expect(code).not.toContainText("original");
  const css = page.getByRole("tab", { name: "CSS" });
  await css.tap();
  await page.keyboard.insertText("b {}");
  await page.keyboard.press("ArrowLeft");
  await page.setViewportSize({ width: 760, height: 360 });
  await expect(css).toHaveAttribute("aria-selected", "true");
  await page.keyboard.insertText("color:red");
  await expect(code).toHaveText("b {color:red}");
  await button(page, "Preview").tap();
  await expect(code).toBeVisible();
  await expect(page.frameLocator('iframe[title="Preview"]').locator("body")).toHaveText("changed");
  await page.goBack();
  await expect(code).toBeFocused();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(code).toHaveText("b {}");
  await page.setViewportSize({ width: 320, height: 340 });
  await expectCodeFits(page, 90);
  await code.press("Control+End");
  await page.keyboard.insertText("\n".repeat(30) + "p { color: blue }");
  await expect(code.locator(".cm-line").last()).toHaveText("p { color: blue }");
  await expect(code.locator(".cm-line").last()).toBeInViewport({ ratio: 1 });
  await code.press("ControlOrMeta+z");
  await expect(code).toHaveText("b {}");
  await expect(button(page, "Send")).toBeInViewport({ ratio: 1 });
  await button(page, "Plugins").tap();
  await page.goBack();
  await expect(page.locator(".plugin-library")).toBeHidden();
  await page.goBack();
  await expect(button(page, "Keep")).toBeVisible();
  await button(page, "Keep").tap();
  await expect(code).toBeFocused();
  await expect(code).toHaveText("b {}");
  await button(page, "Return to text").tap();
  await button(page, "Delete").tap();
  await expect(composer(page)).toHaveText("original");
  await expect(messages(page)).toHaveCount(0);
});

async function insertEditorEmoji(page) {
  const library = page.locator(".plugin-library");
  await library.getByRole("tab", { name: "Emoji" }).tap();
  const cell = library.locator(".emoji-cell").first();
  const symbol = await cell.getAttribute("data-emoji");
  await cell.tap();
  await expect(page.locator("#emoji-dock")).toBeHidden();
  await expect(cell).toBeVisible();
  await expect(page.locator(".cm-content")).toBeFocused();
  return symbol;
}

test("phone Saved Messages replaces the initial selection with emoji and supports undo", async ({ app }) => {
  const page = await savedPage(app, "savedemoji");
  await composer(page).fill("original");
  await composer(page).press("ControlOrMeta+a");
  await openSheet(page);
  const code = page.locator(".cm-content");
  const symbol = await insertEditorEmoji(page);
  await expect(code).toHaveText(symbol);
  await page.keyboard.press("ControlOrMeta+z");
  await expect(code).toHaveText("original");

  await page.getByRole("tab", { name: "CSS" }).tap();
  await page.keyboard.insertText("/* */");
  await code.press("ArrowLeft");
  await code.press("ArrowLeft");
  await page.locator(".plugin-library").getByRole("tab", { name: "Plugins" }).tap();
  const comment = await insertEditorEmoji(page);
  await expect(code).toHaveAttribute("aria-label", "CSS");
  await expect(code).toHaveText(`/* ${comment}*/`);
  await expect(messages(page)).toHaveCount(0);
});

test("phone post tools insert emoji and format escaped text without publication", async ({ app }) => {
  const page = await app.newPage(await app.createAccount("quickpost"), narrow);
  const field = page.getByRole("textbox", { name: "Write a post" });
  await field.fill("<test>");
  await field.press("End");
  await openSheet(page);
  const code = page.locator(".cm-content");
  const symbol = await insertEditorEmoji(page);
  await expect(code).toHaveText(`&lt;test&gt;${symbol}`);
  await page.keyboard.insertText("!");
  await expect(code).toHaveText(`&lt;test&gt;${symbol}!`);
  await code.press("ControlOrMeta+a");
  await page.locator(".plugin-library").getByRole("tab", { name: "Plugins" }).tap();
  await button(page, "Added").tap();
  await button(page.locator(".plugin-grid"), "Жирный").tap();
  await button(page, "Apply").tap();
  await expect(code).toContainText(`&lt;test&gt;${symbol}!`);
  await button(page, "Preview").tap();
  await expect(page.frameLocator('iframe[title="Preview"]').locator("strong")).toContainText(`<test>${symbol}!`);
  await expect(button(page, "Post")).toBeInViewport({ ratio: 1 });
  await expect(page.locator(".post-card")).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
});

test("phone Back dismisses suggestions before leaving code with a pasted multiline draft", async ({ app }) => {
  const page = await app.newPage(await app.createAccount("mobilecode"), narrow);
  const field = page.getByRole("textbox", { name: "Write a post" });
  await field.focus();
  await field.evaluate((element) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", "one\ntwo");
    element.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData }));
  });
  await openSheet(page);
  await button(page, "Plugins").tap();
  const multiline = /^one<br data-df="p-[a-f0-9]+">two$/;
  await expect(page.locator(".cm-content")).toHaveText(multiline);
  await page.setViewportSize({ width: 360, height: 320 });
  await page.keyboard.press("Control+Home");
  await page.keyboard.press("Control+Space");
  const hints = page.locator(".cm-tooltip-autocomplete");
  await expect(hints).toBeInViewport();
  await page.goBack();
  await expect(hints).toBeHidden();
  await expect(page.locator(".cm-content")).toBeVisible();
  await page.goBack();
  await expect(field).toBeVisible();
  const request = page.waitForRequest("**/api/posts");
  await button(page, "Post").tap();
  const { document } = (await request).postDataJSON();
  expect(document.html).toMatch(multiline);
  expect(document.preview).toBe("one two");
});

test("desktop library fills the right side of the chat without covering messages or code", async ({ app }) => {
  const page = await savedPage(app, "sidepanel", { viewport: { width: 1440, height: 900 } });
  await openEditorLibrary(page);
  const library = page.locator(".plugin-library");
  const code = page.locator(".cm-content");
  await expect(library).toHaveCount(1);
  await expect(library).toBeInViewport({ ratio: 1 });
  await expect(code).toBeFocused();
  await page.keyboard.type("draft");
  await expect(code).toHaveText("draft");
  const panel = await library.boundingBox();
  const header = await page.locator(".chat-header").boundingBox();
  const chat = await page.locator(".chat-main").boundingBox();
  expect(Math.abs(panel.y - header.y)).toBeLessThanOrEqual(1);
  expect(Math.abs(panel.y + panel.height - chat.y - chat.height)).toBeLessThanOrEqual(1);
  expect(Math.abs(panel.x + panel.width - chat.x - chat.width)).toBeLessThanOrEqual(1);
  for (const selector of [".chat-messages", ".document-code"]) {
    const area = page.locator(selector);
    await expect(area).toBeInViewport({ ratio: 1 });
    const box = await area.boundingBox();
    expect(box.x + box.width).toBeLessThanOrEqual(panel.x + 1);
  }
  await button(page, "Plugins").click();
  await expect(library).toBeHidden();
  await expect(code).toHaveText("draft");
  await expect(messages(page)).toHaveCount(0);
});

test("switching from desktop to phone keeps the draft on Back", async ({ app }) => {
  const page = await savedPage(app, "resize", { viewport: { width: 1280, height: 800 } });
  await openEditorLibrary(page);
  const code = page.locator(".cm-content");
  await expect(code).toBeFocused();
  await page.keyboard.type("keep this");
  await page.setViewportSize({ width: 800, height: 508 });
  await expectCodeFits(page, 90);
  await expect(page.locator(".plugin-library")).toBeInViewport({ ratio: 1 });
  await page.setViewportSize(narrow.viewport);
  await expectAbove(page.locator(".document-code"), page.locator(".plugin-library"));
  await page.goBack();
  await expect(page.locator(".plugin-library")).toBeHidden();
  await expect(code).toHaveText("keep this");
  await page.goBack();
  await button(page, "Keep").click();
  await expect(code).toHaveText("keep this");
});

test("expanding the desktop composer keeps preview beside the same code", async ({ app }) => {
  const page = await app.newPage(await app.createAccount("expand"));
  await page.getByRole("textbox", { name: "Write a post" }).fill("original");
  await button(page, "Code editor").click();
  await button(page, "Preview").click();
  const code = page.locator(".cm-content");
  const initial = await code.boundingBox();
  await expectCodeFits(page);
  await button(page, "Expand editor").click();
  const expanded = await code.boundingBox();
  await expectCodeFits(page);
  expect(expanded.width).toBeGreaterThan(initial.width);
  const preview = page.locator(".document-preview");
  expect((await preview.boundingBox()).x).toBeGreaterThanOrEqual(expanded.x + expanded.width - 1);
  await button(page, "Collapse editor").click();
  await expect(code).toHaveText("original");
  await expect(preview.frameLocator('iframe[title="Preview"]').locator("body")).toHaveText("original");
});
