import { composer, expect, openChat, showChats, test } from "./fixtures.js";

const button = (page, name) => page.getByRole("button", { name, exact: true });
const phone = { isMobile: true, hasTouch: true, viewport: { width: 443, height: 992 } };

async function expectAnchored(page) {
  const popup = page.locator("#emoji-dock");
  await expect(page.locator("#emoji-btn")).toBeInViewport({ ratio: 1 });
  await expect(popup).toBeInViewport({ ratio: 1 });
  await expect.poll(async () => {
    const anchor = await page.locator("#emoji-btn").boundingBox();
    const box = await popup.boundingBox();
    return Math.min(Math.abs(anchor.y - box.y - box.height), Math.abs(box.y - anchor.y - anchor.height));
  }).toBeLessThanOrEqual(8);
}

for (const chat of [true, false]) {
  test(`emoji stays by the button and preserves edited ${chat ? "messages" : "posts"}`, async ({ app }) => {
    const page = await app.newPage(await app.createAccount("emojiux"), phone);
    if (chat) {
      await showChats(page);
      await openChat(page, "Saved Messages");
    }
    await (chat ? composer(page) : page.locator("#post-content")).fill("hello");
    await button(page, "Plugins").tap();
    const code = page.locator(".cm-content");
    await expect(code).toBeFocused();
    await code.press("End");
    await page.keyboard.insertText("!");
    await button(page, "Added").tap();
    const toggle = page.locator("#emoji-btn");
    const counter = button(page, "Счётчик");
    await counter.scrollIntoViewIfNeeded();
    const label = counter.locator("strong");
    expect(await label.evaluate(node => node.clientHeight >= node.scrollHeight)).toBe(true);
    await expect(toggle).toBeInViewport({ ratio: 1 });
    await button(page, "Plugins").tap();
    await button(page, "Plugins").tap();
    await expect(counter).toBeInViewport();
    await expect(toggle).toBeInViewport({ ratio: 1 });
    await toggle.tap();
    await expectAnchored(page);
    await page.setViewportSize({ width: 390, height: 410 });
    await expect(toggle).toBeInViewport();
    await expectAnchored(page);
    await page.goBack();
    await expect(page.locator("#emoji-dock")).toBeHidden();
    await expect(page.locator(".plugin-library")).toBeVisible();
    await expect(page.locator("#quick-plugin")).toBeVisible();
    await toggle.tap();
    await page.locator("#emoji-dock .emoji-cell").first().tap();
    await expect(code).toHaveText("hello!😀");
    await expect(code).toBeFocused();
    await button(page, "Plugins").tap();
    await page.locator("#quick-plugin").selectOption({ index: 1 });
    await expect(page.locator(".toast")).toContainText("next text");
    await expect(code).toHaveText("hello!😀");
  });
}

test("a first emoji keeps focus and diagnostics fit above the phone keyboard", async ({ app }) => {
  const page = await app.newPage(await app.createAccount("emojiempty"), phone);
  await button(page, "Profile").tap();
  await page.locator(".profile-settings summary").tap();
  await page.locator("#language").selectOption("ru");
  await button(page, "Чаты").tap();
  await page.locator(".chat-item[data-saved=true]").tap();
  await button(page, "Плагины").tap();
  await page.locator("#emoji-btn").tap();
  await page.locator('#emoji-dock [data-emoji="😀"]').tap();
  const code = page.locator(".cm-content");
  await expect(code).toBeFocused();
  await page.keyboard.insertText(" Привет");
  await expect(code).toHaveText("😀 Привет");
  await page.setViewportSize({ width: 320, height: 320 });
  await page.getByRole("tab", { name: "JavaScript" }).tap();
  await page.keyboard.insertText("const button = ");
  const error = page.locator(".source-error");
  await expect(error).toContainText("Неожиданный токен");
  await expect(error).toBeInViewport({ ratio: 1 });
  expect(await error.evaluate(el => el.scrollHeight <= el.clientHeight)).toBe(true);
  await expect(code).toBeFocused();
});

test("Escape and outside clicks close emoji. Escape closes New Chat without leaving the editor", async ({ app }) => {
  const page = await app.newPage(await app.createAccount("escape"));
  await showChats(page);
  await openChat(page, "Saved Messages");
  const trigger = page.locator("#emoji-btn");
  await trigger.click();
  await expectAnchored(page);
  await page.locator("#emoji-search").fill("heart");
  await page.keyboard.press("Escape");
  await expect(page.locator("#emoji-dock")).toBeHidden();
  await trigger.click();
  await composer(page).click();
  await expect(page.locator("#emoji-dock")).toBeHidden();
  await button(page, "Plugins").click();
  await button(page, "+ New").click();
  await button(page, "Group").click();
  await page.keyboard.press("Escape");
  await expect(page.locator(".new-chat-dialog")).toBeHidden();
  await expect(page.locator(".plugin-library")).toBeVisible();
});

test("switching locale preserves drafts and lays out a narrow profile", async ({ app }) => {
  const page = await app.newPage(await app.createAccount("profile"), {
    ...phone, viewport: { width: 320, height: 760 },
  });
  await page.locator("#post-content").fill("Отзыв");
  await button(page, "Profile").tap();
  await page.locator(".profile-settings summary").tap();
  await page.locator("#language").selectOption("ru");
  await expect(page.locator("html")).toHaveAttribute("lang", "ru");
  await expect(button(page, "Изменить профиль")).toBeVisible();
  const name = await page.locator(".profile-top h2").boundingBox();
  expect(name.width).toBeGreaterThan(150);
  await button(page, "Лента").tap();
  await expect(page.locator("#post-content")).toHaveText("Отзыв");
  await button(page, "Плагины").tap();
  await expect(button(page, "Добавленные")).toBeVisible();
  await expect(button(page, "Предпросмотр")).toBeVisible();
  await expect(button(page, "Опубликовать")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  await page.reload();
  await expect(button(page, "Чаты")).toBeVisible();
  await button(page, "Профиль").tap();
  await page.locator(".profile-settings summary").tap();
  await page.locator("#language").selectOption("auto");
  await expect(button(page, "Profile")).toBeVisible();
});
