import { composer, expect, openChat, openEditorLibrary, showChats, test } from "./fixtures.js";

const button = (page, name) => page.getByRole("button", { name, exact: true });
const code = (page) => page.locator(".cm-content");
const options = (page) => page.locator(".cm-tooltip-autocomplete");
const tab = (page, name) => page.getByRole("tab", { name, exact: true });
// Vite serves source modules in dev and hashed chunks in production.
const editorModule = /\/DocumentComposer(?:-[\w-]+)?\.jsx?(?:\?|$)/;

async function openEditor(page) {
  await showChats(page);
  await openChat(page, "Saved Messages");
  await button(page, "Code editor").click();
  await expect(code(page)).toBeVisible();
}

async function accept(page, expected) {
  await expect(options(page).locator('[aria-selected="true"]')).toContainText(expected);
  await page.keyboard.press("Enter");
  await expect(options(page)).toBeHidden();
}

for (const [surface, width] of [["chat", 443], ["feed", 360], ["chat", 1280]]) {
  test(`validation stays below the last line without shifting the ${surface} editor at ${width}px`, async ({ app }) => {
    const page = await app.newPage(await app.createAccount("diagnostic"), {
      viewport: { width, height: 800 }, isMobile: width < 700, hasTouch: true,
    });
    if (surface === "chat") {
      await showChats(page);
      await openChat(page, "Saved Messages");
    }
    await openEditorLibrary(page);
    await expect(code(page)).toBeFocused();
    await button(page, "Plugins").click();
    await tab(page, "JavaScript").click();
    await page.keyboard.insertText("// line\n".repeat(30) + "let x = 1");
    const submit = button(page, surface === "chat" ? "Send" : "Post");
    const error = page.locator(".source-error");
    const last = code(page).locator(".cm-line").last();
    const layout = () => page.locator(".document-composer, .document-code, .cm-editor, .cm-line:last-child")
      .evaluateAll(nodes => nodes.map(node => {
        const { top, bottom } = node.getBoundingClientRect();
        return [top, bottom];
      }));

    await expect(submit).toBeEnabled();
    for (const preview of [false, true]) {
      if (preview) {
        await button(page, "Preview").click();
        await expect(page.locator('iframe[title="Preview"]')).toBeVisible();
      }
      await expect(last).toBeInViewport({ ratio: 0.99 });
      const before = await layout();
      await code(page).press("Backspace");
      await expect(error).toContainText("JavaScript");
      await expect(error).toBeInViewport({ ratio: 1 });
      await expect(submit).toBeDisabled();
      expect(await layout()).toEqual(before);
      const area = await page.locator(".document-code").boundingBox();
      expect((await error.boundingBox()).y).toBeGreaterThanOrEqual(area.y + area.height - 1);
      await expect(code(page)).toBeFocused();
      await page.keyboard.insertText("1");
      await expect(error).toHaveCount(0);
      await expect(submit).toBeEnabled();
      expect(await layout()).toEqual(before);
    }
  });
}

test("Chats preloads the editor once without mounting it", async ({ app }) => {
  const page = await app.newPage(await app.createAccount("prefetch"));
  const loads = () =>
    page.evaluate(
      (pattern) =>
        performance
          .getEntriesByType("resource")
          .filter((entry) => new RegExp(pattern).test(entry.name)).length,
      editorModule.source,
    );
  expect(await loads()).toBe(0);
  await showChats(page);
  await expect.poll(loads).toBe(1);
  await expect(page.locator(".cm-editor")).toHaveCount(0);
  await openChat(page, "Saved Messages");
  await button(page, "Code editor").click();
  await expect(code(page)).toBeVisible();
  expect(await loads()).toBe(1);
});

test("clearing a message empties all tabs and keeps the editor ready for input", async ({ app }) => {
  const page = await app.newPage(await app.createAccount("clear"), { viewport: { width: 320, height: 760 } });
  await showChats(page);
  await openChat(page, "Saved Messages");
  await expect(page.getByTitle("Attach", { exact: true })).toHaveCount(0);
  await openEditorLibrary(page);
  await expect(code(page)).toBeInViewport();
  await expect(code(page)).toBeEditable();
  await button(page, "Plugins").click();
  await expect(code(page)).toBeFocused();
  await page.keyboard.insertText("<b>test</b>");
  await tab(page, "CSS").click();
  await page.keyboard.insertText("b { color: red }");
  await tab(page, "JavaScript").click();
  await page.keyboard.insertText("const value = 5");
  await button(page, "Preview").click();
  const preview = page.locator('iframe[title="Preview"]');
  await expect(preview).toBeVisible();
  await expect(button(page, "Send")).toBeInViewport({ ratio: 1 });
  await button(page, "Clear all").click();
  await button(page, "Clear").click();
  await expect(preview).toHaveCount(0);
  await expect(code(page)).toBeFocused();
  await expect(tab(page, "JavaScript")).toHaveAttribute("aria-selected", "true");
  for (const name of ["JavaScript", "CSS", "HTML"]) {
    await tab(page, name).click();
    await expect(code(page).locator(".cm-placeholder")).toBeVisible();
  }
  await expect(button(page, "Send")).toBeDisabled();
  await page.keyboard.insertText("fresh");
  await button(page, "Send").click();
  await expect(page.frameLocator(".message iframe").locator("body")).toHaveText("fresh");
});

test("language suggestions, HTML selectors and template fields use the active tab", async ({ app }) => {
  const page = await app.newPage(await app.createAccount("complete"));
  await openEditor(page);
  await page.keyboard.type("<di");
  await expect(options(page)).toContainText("div");
  await page.keyboard.press("Escape");
  await expect(options(page)).toBeHidden();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.insertText('<p id="headline" class="card badge">');
  await page.keyboard.type("{{te");
  await accept(page, "{{text}}");
  await expect(code(page)).toContainText(">{{text}}");
  await tab(page, "CSS").click();
  await page.keyboard.type(".ba");
  await accept(page, ".badge");
  await page.keyboard.type(", #he");
  await accept(page, "#headline");
  await page.keyboard.type(" { color: {{co");
  await accept(page, "{{color}}");
  await expect(code(page)).toHaveText(".badge, #headline { color: {{color}}}");
  await page.keyboard.type("; displ");
  await expect(options(page)).toContainText("display");
  await tab(page, "JavaScript").click();
  await page.keyboard.press("Control+Space");
  await expect(options(page)).toContainText("{{speed}}");
  await expect(options(page)).toContainText("{{text}}");
  await expect(options(page)).not.toContainText("{{selection}}");
  await page.keyboard.press("Escape");
  await page.keyboard.type("const waveSpeed = 1; wav");
  await accept(page, "waveSpeed");
  await expect(code(page)).toHaveText("const waveSpeed = 1; waveSpeed");
});

test("a failed lazy import leaves chat usable and can be retried", async ({ app }) => {
  const page = await app.newPage(await app.createAccount("retry"));
  await page.route(editorModule, (route) => route.abort());
  await showChats(page);
  await openChat(page, "Saved Messages");
  await composer(page).fill("original");
  await button(page, "Code editor").click();
  await expect(page.locator(".editor-failure")).toBeVisible();
  await expect(page.locator("#chat-header")).toContainText("Saved Messages");
  await page.unroute(editorModule);
  await button(page, "Retry").click();
  await expect(code(page)).toHaveText("original");
});

test("a render failure is contained and retry restores all three buffers", async ({ app }) => {
  const page = await app.newPage(await app.createAccount("recover"));
  // Fail while rendering library cards, independently of the bundler's chunk boundaries.
  await page.route("**/api/plugins", (route) => route.fulfill({ json: [null] }), { times: 1 });
  await openEditor(page);
  await page.keyboard.insertText("<b>test</b>");
  await tab(page, "CSS").click();
  await page.keyboard.insertText("b {color:red}");
  await tab(page, "JavaScript").click();
  await page.keyboard.insertText("const value = 5");
  await button(page, "Plugins").click();
  await expect(page.locator(".editor-failure")).toBeVisible();
  await expect(page.locator("#chat-header")).toContainText("Saved Messages");
  await button(page, "Retry").click();
  await expect(code(page)).toHaveText("const value = 5");
  await tab(page, "CSS").click();
  await expect(code(page)).toHaveText("b {color:red}");
  await tab(page, "HTML").click();
  await expect(code(page)).toHaveText("<b>test</b>");
});
