import { composer, expect, login, logout, openChat, reloadSignedIn, showChats, test } from "./fixtures.js";

const button = (root, name) => root.getByRole("button", { name, exact: true });
const phone = { isMobile: true, hasTouch: true, viewport: { width: 360, height: 800 } };
const panel = (page) => page.locator(".plugin-library");
const tab = (page, name) => panel(page).getByRole("tab", { name, exact: true });

async function saved(page) {
  await showChats(page);
  await openChat(page, "Saved Messages");
}

async function expectDraft(field, expected) {
  // The quick field renders emoji as images, which textContent skips.
  await expect.poll(() => field.evaluate((root) => {
    const copy = root.cloneNode(true);
    for (const image of copy.querySelectorAll("img")) image.replaceWith(image.alt);
    return copy.textContent;
  })).toBe(expected);
}

for (const mobile of [false, true]) {
  for (const chat of [false, true]) {
    const submit = chat ? "Send" : "Post";
    test(`${mobile ? "phone" : "desktop"} quick ${submit} uses the current caret and selection for emoji`, async ({ app }) => {
      const page = await app.newPage(await app.createAccount("quickemoji"), mobile ? phone : {});
      const activate = (control) => mobile ? control.tap() : control.click();
      if (chat) await saved(page);
      const field = chat ? composer(page) : page.locator("#post-content");
      const form = page.locator(chat ? "#chat-input-form" : "#post-form");
      const controls = form.locator("button");
      await expect(controls).toHaveCount(3);
      for (const [index, name] of ["Emoji", "Code editor", submit].entries()) {
        await expect(controls.nth(index)).toHaveAccessibleName(name);
        await expect(controls.nth(index)).toBeInViewport({ ratio: 1 });
      }
      const gaps = await form.evaluate((root) => {
        const bounds = (selector) => root.querySelector(selector).getBoundingClientRect();
        const emoji = bounds("#emoji-btn img");
        const label = document.createRange();
        label.selectNodeContents(root.querySelector(".source-open"));
        const code = label.getBoundingClientRect();
        return {
          field: emoji.left - bounds(".chat-input-field").right,
          emoji: code.left - emoji.right,
          submit: bounds('button[type="submit"]').left - code.right,
        };
      });
      expect(Math.abs(gaps.emoji - gaps.submit)).toBeLessThanOrEqual(2);
      if (chat) expect(Math.max(...Object.values(gaps)) - Math.min(...Object.values(gaps))).toBeLessThanOrEqual(4);

      // Leave a stale saved range at the start before typing at the end.
      await field.fill("ab");
      await field.press("Home");
      await field.press("Tab");
      await expect(field).not.toBeFocused();
      await activate(field);
      await field.press("End");
      await page.keyboard.insertText("cd");
      const emoji = form.locator("#emoji-btn");
      const dock = page.locator("#emoji-dock");
      const grin = dock.locator('[data-emoji="😀"]');
      await activate(emoji);
      await activate(grin);
      await expectDraft(field, "abcd😀");
      await activate(dock.locator("#emoji-dock-close"));

      await field.press("Home");
      await field.press("ArrowRight");
      await field.press("Shift+ArrowRight");
      await activate(emoji);
      const search = dock.locator("#emoji-search");
      await search.fill("grinning");
      await expect(search).toBeFocused();
      await activate(grin);
      await expectDraft(field, "a😀cd😀");
      await activate(grin);
      await expectDraft(field, "a😀😀cd😀");
      await expect(page.locator(".document-composer, .plugin-library")).toHaveCount(0);
    });
  }
}

async function enterEditor(page, selected) {
  await button(page, "Code editor").click();
  await expect(page.locator(".cm-content")).toBeVisible();
  await expect(button(page, "Plugins")).toHaveAttribute("aria-expanded", String(!!selected));
  if (selected) await expect(tab(page, selected)).toHaveAttribute("aria-selected", "true");
  else await expect(panel(page)).toBeHidden();
}

test("the library choice follows the account across composers and reloads on one device", async ({ app }) => {
  const account = await app.createAccount("panel");
  const page = await app.newPage(account);
  await enterEditor(page);
  await button(page, "Plugins").click();
  await expect(tab(page, "Plugins")).toHaveAttribute("aria-selected", "true");
  await tab(page, "Emoji").click();
  await button(page, "Return to text").click();
  const other = await app.newPage(account, phone);
  await enterEditor(other);
  await reloadSignedIn(page);
  await saved(page);
  await enterEditor(page, "Emoji");
  await button(page, "Plugins").click();
  await button(page, "Return to text").click();
  await reloadSignedIn(page);
  await button(page, "Feed").click();
  await enterEditor(page);
  await button(page, "Plugins").click();
  await expect(tab(page, "Emoji")).toHaveAttribute("aria-selected", "true");
  await button(page, "Return to text").click();
  await logout(page);
  await login(page, await app.createAccount("otherpanel"));
  await enterEditor(page);
  await logout(page);
  await login(page, account);
  await enterEditor(page, "Emoji");
});

test("Preview and Apply hide the panel only until the next editor session", async ({ app }) => {
  const page = await app.newPage(await app.createAccount("panelhide"), phone);
  await page.locator("#post-content").fill("draft");
  await enterEditor(page);
  await button(page, "Plugins").tap();
  await tab(page, "Emoji").tap();
  await button(page, "Preview").tap();
  await expect(panel(page)).toBeHidden();
  await button(page, "Return to text").tap();
  await enterEditor(page, "Emoji");
  await tab(page, "Plugins").tap();
  await button(panel(page), "Added").tap();
  await button(panel(page), "Локальный счётчик").tap();
  await button(page, "Apply").tap();
  await expect(panel(page)).toBeHidden();
  await button(page, "Return to text").tap();
  await button(page.getByRole("alertdialog"), "Delete").tap();
  await enterEditor(page, "Plugins");
});
