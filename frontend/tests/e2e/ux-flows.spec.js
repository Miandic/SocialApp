import { composer, createDirectChat, expect, openChat, openEditorLibrary, showChats, test } from "./fixtures.js";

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
  const target = chat ? "messages" : "posts";
  test(`emoji popup stays anchored when resizing quick ${target}`, async ({ app }) => {
    const page = await app.newPage(await app.createAccount("popup"), chat ? phone : {});
    if (chat) {
      await createDirectChat(page, await app.createAccount("peer"));
      await page.locator("#emoji-btn").tap();
    } else await page.locator("#emoji-btn").click();
    await expectAnchored(page);
    await page.setViewportSize({ width: chat ? 390 : 1100, height: chat ? 410 : 650 });
    await expectAnchored(page);
    await page.locator("#emoji-dock-close").click();
    await expect(page.locator("#emoji-dock")).toBeHidden();
  });

  for (const mobile of [true, false]) {
    const device = mobile ? "phone" : "desktop";
    test(`${device} ${target} preserve selection across library tabs and insert emoji repeatedly`, async ({ app }) => {
      const options = mobile ? phone : { viewport: { width: 1440, height: 900 } };
      const page = await app.newPage(await app.createAccount("emojiux"), options);
      const activate = (control) => mobile ? control.tap() : control.click();
      if (chat) {
        await showChats(page);
        await openChat(page, "Saved Messages");
      }
      await (chat ? composer(page) : page.locator("#post-content")).fill("hello");
      await openEditorLibrary(page, { touch: mobile });
      const code = page.locator(".cm-content");
      const panel = page.locator(".plugin-library");
      const tabs = panel.getByRole("tablist", { name: "Emoji and plugins" });
      const plugins = tabs.getByRole("tab", { name: "Plugins", exact: true });
      const emoji = tabs.getByRole("tab", { name: "Emoji", exact: true });
      await expect(code).toBeFocused();
      await expect(tabs.getByRole("tab")).toHaveText(["Emoji", "Plugins"]);
      await expect(panel.getByRole("tabpanel", { name: "Plugins" })).toBeVisible();
      await expect(plugins).toHaveAttribute("aria-selected", "true");
      await expect(emoji).toHaveAttribute("aria-selected", "false");
      await expect(page.locator(".quick-tools, #quick-plugin, #emoji-btn")).toHaveCount(0);
      await expect(panel.locator("#emoji-search")).toHaveCount(0);
      await code.press("End");
      await page.keyboard.insertText("!");
      await activate(button(panel, "Added"));
      if (mobile) {
        const counter = button(panel, "Локальный счётчик");
        await counter.scrollIntoViewIfNeeded();
        const label = counter.locator("strong");
        expect(await label.evaluate(node => node.clientHeight >= node.scrollHeight)).toBe(true);
        await expect(emoji).toBeInViewport({ ratio: 1 });
        await button(page, "Plugins").tap();
        await button(page, "Plugins").tap();
        await expect(counter).toBeInViewport();
        await expect(emoji).toBeInViewport({ ratio: 1 });
      }

      await code.press("End");
      await code.press("ArrowLeft");
      await code.press("Shift+ArrowLeft");
      await activate(emoji);
      await expect(emoji).toHaveAttribute("aria-selected", "true");
      await expect(plugins).toHaveAttribute("aria-selected", "false");
      await expect(panel.locator(".plugin-grid")).toBeHidden();
      if (mobile) await plugins.tap();
      else {
        await emoji.press("ArrowRight");
        await expect(plugins).toBeFocused();
      }
      await expect(button(panel, "Added")).toHaveAttribute("aria-pressed", "true");
      await expect(code).toHaveText("hello!");
      await activate(emoji);
      await expect(panel.getByRole("tabpanel", { name: "Emoji" })).toBeVisible();
      await activate(panel.locator('.emoji-tab[data-cat="1"]'));
      await expect(panel.locator('.emoji-section[data-section="1"] .emoji-cell').first()).toBeInViewport();
      const search = panel.locator("#emoji-search");
      await search.fill("grinning");
      await activate(panel.locator('.emoji-cell[data-emoji="😀"]'));
      await expect(code).toHaveText("hell😀!");
      await expect(code).toBeFocused();
      await expect(search).toBeInViewport();
      await search.fill("😄");
      await activate(panel.locator('.emoji-cell[data-emoji="😄"]'));
      await expect(code).toHaveText("hell😀😄!");
      await expect(code).toBeFocused();
      await expect(emoji).toHaveAttribute("aria-selected", "true");
      await expect(page.locator("#emoji-dock, #emoji-hover-popup, #emoji-btn, #quick-plugin")).toHaveCount(0);
      if (mobile) await page.goBack();
      else await page.keyboard.press("Escape");
      await expect(panel).toBeHidden();
      await expect(code).toHaveText("hell😀😄!");
    });
  }
}

test("a first emoji keeps focus and diagnostics fit above the phone keyboard", async ({ app }) => {
  const page = await app.newPage(await app.createAccount("emojiempty"), phone);
  await button(page, "Profile").tap();
  await page.locator(".profile-settings summary").tap();
  await page.locator("#language").selectOption("ru");
  await button(page, "Чаты").tap();
  await page.locator(".chat-item[data-saved=true]").tap();
  await button(page, "Редактор кода").tap();
  await button(page, "Плагины").tap();
  await page.getByRole("tab", { name: "Эмодзи" }).tap();
  await page.locator('.plugin-library [data-emoji="😀"]').tap();
  const code = page.locator(".cm-content");
  await expect(code).toBeFocused();
  await page.keyboard.insertText(" Привет");
  await expect(code).toHaveText("😀 Привет");
  await button(page, "Плагины").tap();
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
  await openEditorLibrary(page);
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
  await expect(button(page, "Опубликовать")).toBeInViewport({ ratio: 1 });
  expect((await page.locator("#post-content").boundingBox()).width).toBeGreaterThan(150);
  await button(page, "Редактор кода").tap();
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
