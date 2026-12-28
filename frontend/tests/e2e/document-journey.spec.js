import { composer, expect, messages, openChat, openEditorLibrary, reloadSignedIn, showChats, test } from "./fixtures.js";

const button = (root, name) => root.getByRole("button", { name, exact: true });

for (const phone of [false, true]) {
  for (const post of [false, true]) {
    const surface = post ? "feed" : "saved messages";
    test(`${surface} on ${phone ? "phone" : "desktop"} keeps plugin and JS edits after reload`, async ({ app }) => {
      const viewport = phone ? { width: 360, height: 760 } : { width: 1440, height: 900 };
      const page = await app.newPage(await app.createAccount("journey"), {
        viewport, isMobile: phone, hasTouch: phone,
      });
      async function open() {
        if (post) return;
        await showChats(page);
        await openChat(page, "Saved Messages");
      }

      await open();
      const input = post ? page.getByRole("textbox", { name: "Write a post" }) : composer(page);
      const published = post ? page.locator(".post-card") : messages(page);
      const submit = button(page, post ? "Post" : "Send");
      await input.fill("Привет");
      await input.press("ControlOrMeta+a");
      await openEditorLibrary(page);
      await button(page, "Added").click();
      await button(page.locator(".plugin-grid"), "Жирный").click();
      await button(page, "Apply").click();
      await expect(page.locator(".cm-content")).toContainText("Привет");
      await page.getByRole("tab", { name: "JavaScript" }).click();
      // Simulate the reduced viewport above an on-screen keyboard.
      if (phone) await page.setViewportSize({ width: viewport.width, height: 320 });
      await page.keyboard.press("ControlOrMeta+End");
      await page.keyboard.insertText('\ndocument.querySelector("strong")?.');
      await page.keyboard.type("appe");
      const selected = page.locator('.cm-tooltip-autocomplete [aria-selected="true"]');
      await expect(selected).toHaveText("append");
      await expect(selected).toBeInViewport({ ratio: 1 });
      await expect(page.locator(".cm-cursor-primary")).toBeInViewport();
      await expect(submit).toBeInViewport({ ratio: 1 });
      await page.keyboard.press("Enter");
      await page.keyboard.insertText('("!");');
      await expect(page.locator(".cm-content")).toContainText('append("!");');
      await expect(published).toHaveCount(0);
      if (phone) await page.setViewportSize(viewport);
      await button(page, "Preview").click();
      const preview = page.frameLocator('iframe[title="Preview"]');
      await expect(preview.locator("strong")).toHaveText("Привет!");
      await button(page, "Preview").click();
      await expect(page.locator(".cm-content")).toContainText('append("!");');
      await submit.click();
      const result = published.frameLocator("iframe").locator("strong");
      await expect(result).toHaveText("Привет!");
      await reloadSignedIn(page);
      await open();
      await expect(result).toHaveText("Привет!");
    });
  }
}
