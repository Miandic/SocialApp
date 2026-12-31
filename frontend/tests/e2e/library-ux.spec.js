import { composer, expect, openChat, openEditorLibrary, showChats, test } from "./fixtures.js";

const button = (root, name) => root.getByRole("button", { name, exact: true });
const tab = (page, name) => page.getByRole("tab", { name, exact: true });
const phone = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };

async function openLibrary(app, name, options) {
  const page = await app.newPage(await app.createAccount(name), options);
  await showChats(page);
  await openChat(page, "Saved Messages");
  await openEditorLibrary(page);
  await expect(page.locator(".cm-content")).toBeFocused();
  return page;
}

test("a modifier follows selection and code edits made after opening its settings", async ({ app }) => {
  const page = await openLibrary(app, "liveselect");
  const code = page.locator(".cm-content");
  await page.keyboard.insertText("one");
  await button(page, "Added").click();
  await button(page.locator(".plugin-grid"), "Жирный").click();
  const apply = button(page, "Apply");
  await expect(apply).toBeDisabled();
  await code.press("ControlOrMeta+a");
  const strong = page.frameLocator('iframe[title="Sample"]').locator("strong");
  await expect(strong).toHaveText("one");
  await code.press("End");
  await page.keyboard.insertText(" two");
  await expect(apply).toBeDisabled();
  for (let i = 0; i < 3; i++) await code.press("Shift+ArrowLeft");
  await expect(strong).toHaveText("two");
  await tab(page, "CSS").click();
  await page.keyboard.insertText("strong { color: red }");
  await apply.click();
  await expect(code).toContainText("one ");
  await expect(code).toContainText("two</strong>");
  await tab(page, "CSS").click();
  await expect(code).toContainText("strong { color: red }");
});

test("clear requires confirmation and one undo restores all tabs and their histories", async ({ app }) => {
  const page = await openLibrary(app, "clearundo");
  await button(page, "Plugins").click();
  const code = page.locator(".cm-content");
  const entries = [["HTML", "original"], ["CSS", "b {}"], ["JavaScript", "let n = 1"]];
  for (const [name, text] of entries) {
    await tab(page, name).click();
    await page.keyboard.insertText(text);
  }
  await button(page, "Clear all").click();
  await page.keyboard.press("Escape");
  await expect(code).toHaveText("let n = 1");
  for (const keyboard of [false, true]) {
    await button(page, "Clear all").click();
    await button(page, "Clear").click();
    await expect(code.locator(".cm-placeholder")).toBeVisible();
    if (keyboard) await code.press("ControlOrMeta+z");
    else await button(page, "Undo clear").click();
    for (const [name, text] of entries) {
      await tab(page, name).click();
      await expect(code).toHaveText(text);
    }
  }
  await code.press("ControlOrMeta+z");
  await expect(code.locator(".cm-placeholder")).toBeVisible();
});

test("Back unwinds settings and library while the arrow returns directly to text", async ({ app }) => {
  const page = await openLibrary(app, "steps", phone);
  const panel = page.locator(".plugin-library");
  await expect(button(page, "Close plugins")).toHaveCount(0);
  await page.keyboard.insertText("draft");
  await button(page, "Favorites").tap();
  await expect(panel.locator(".library-empty")).toBeVisible();
  const added = button(page, "Added");
  await added.tap();
  const cards = panel.locator(".plugin-grid");
  const counter = button(cards, "Локальный счётчик");
  await counter.scrollIntoViewIfNeeded();
  const scrollPosition = () => cards.evaluate((element) => element.scrollTop);
  const offset = await scrollPosition();
  expect(offset).toBeGreaterThan(0);
  await counter.tap();
  await expect(button(page, "Apply")).toBeVisible();
  await page.goBack();
  await expect(added).toHaveAttribute("aria-pressed", "true");
  await expect.poll(scrollPosition).toBe(offset);
  await expect(tab(panel, "Emoji")).toBeInViewport({ ratio: 1 });
  await page.goBack();
  await expect(panel).toBeHidden();
  await button(page, "Plugins").tap();
  await expect(added).toHaveAttribute("aria-pressed", "true");
  await expect.poll(scrollPosition).toBe(offset);
  await expect(added).toBeInViewport({ ratio: 1 });
  await expect(tab(panel, "Emoji")).toBeInViewport({ ratio: 1 });
  await button(page, "Return to text").tap();
  await button(page, "Keep").tap();
  await expect(page.locator(".cm-content")).toHaveText("draft");
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
  await page.goBack();
  await button(page, "Delete").tap();
  await expect(composer(page)).toBeVisible();
});

for (const height of [410, 320]) {
  test(`mobile tools and counter input stay usable at ${height}px`, async ({ app }) => {
    const page = await openLibrary(app, "smalltools", phone);
    await page.keyboard.insertText("edited");
    await page.evaluate((height) => {
      Object.defineProperty(visualViewport, "height", { value: height, configurable: true });
      visualViewport.dispatchEvent(new Event("resize"));
    }, height);
    const panel = page.locator(".plugin-library");
    await tab(panel, "Emoji").tap();
    for (const control of [tab(panel, "Plugins"), panel.locator("#emoji-search"), panel.locator(".emoji-cell").first()]) {
      await expect(control).toBeVisible();
      const box = await control.boundingBox();
      expect(box.y + box.height).toBeLessThanOrEqual(height);
    }
    await tab(panel, "Plugins").tap();
    await button(page, "Added").tap();
    await button(page.locator(".plugin-grid"), "Локальный счётчик").tap();
    const input = page.getByLabel("Текст", { exact: true });
    await input.tap();
    await input.fill("Проверка");
    await expect(page.frameLocator('iframe[title="Sample"]').getByRole("button")).toHaveText("Проверка 0");
    const field = await input.boundingBox();
    expect(field.y + field.height).toBeLessThanOrEqual(height);
    expect(field.y + field.height).toBeLessThanOrEqual((await button(page, "Apply").boundingBox()).y);
    await button(page, "Apply").tap();
    await expect(page.locator(".cm-content")).toContainText("edited");
    await expect(page.locator(".cm-content")).toContainText("Проверка");
  });
}
