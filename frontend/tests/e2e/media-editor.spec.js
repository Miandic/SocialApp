import { expect, test, openChat, openEditorLibrary, showChats } from "./fixtures.js";

const button = (page, name) => page.getByRole("button", { name, exact: true });
const tab = (page, name) => page.getByRole("tab", { name, exact: true });
const textFile = (name, value) => ({ name, mimeType: "text/plain", buffer: Buffer.from(value) });
const title = "Текстовый файл";

async function write(page, language, code) {
  await tab(page, language).click();
  await page.locator(".plugin-page .cm-content").press("ControlOrMeta+a");
  await page.keyboard.insertText(code);
}

async function createPlugin(page) {
  await showChats(page);
  await openChat(page, "Saved Messages");
  await openEditorLibrary(page);
  await button(page, "Create sticker").click();
  await page.getByLabel("Title", { exact: true }).fill(title);
  const assets = page.locator(".plugin-metadata");
  await assets.getByLabel("Plugin files").setInputFiles(textFile("public.txt", "common"));
  const token = await assets.getByLabel("public.txt", { exact: true }).inputValue();
  expect(token).toMatch(/^media:[\da-f-]{36}$/);
  await tab(page, "Uniforms").click();
  await button(page, "+ Add parameter").click();
  const form = page.locator(".uniform-form");
  await form.getByLabel("Name", { exact: true }).fill("letter");
  await form.getByRole("combobox", { name: "Type", exact: true }).selectOption("File");
  await form.getByLabel("Label", { exact: true }).fill("Письмо");
  await form.getByLabel("File types").fill(".txt");
  await write(page, "HTML", '<b id="heading"></b><span data-media-name="{{letter}}"></span>');
  await write(page, "JavaScript",
    'plugin.media.blob("' + token + '").then(blob => blob.text()).then(text => plugin.getElementById("heading").textContent = text);');
  await page.locator(".plugin-sample").getByLabel("Письмо").setInputFiles(textFile("preview.txt", "local"));
  await expect(page.frameLocator('iframe[title="Preview"]').locator("b")).toHaveText("common");
  const saved = page.waitForRequest((req) => req.method() === "POST" && req.url().endsWith("/api/plugins"));
  await button(page, "Release v1").click();
  const body = (await saved).postDataJSON().source;
  expect(body.resources).toHaveLength(1);
  expect(body.resources[0]).toContain("public.txt");
  expect(JSON.stringify(body)).not.toContain("preview.txt");
  expect(body.uniforms[0]).toMatchObject({ initial: null, required: true, accept: ".txt" });
  await expect(page.locator(".plugin-page")).toHaveCount(0);
}

test("plugin assets persist, file uniforms stay per insertion and survive clear with undo", async ({ app }) => {
  const page = await app.newPage(await app.createAccount("masset"));
  await createPlugin(page);
  const panel = page.locator(".plugin-library");
  for (const name of ["first.txt", "second.txt"]) {
    if (name === "second.txt") await button(page, "Plugins").click();
    await button(panel, title).click();
    await expect(button(panel, "Apply")).toBeDisabled();
    await panel.getByLabel("Письмо").setInputFiles(textFile(name, name));
    const sample = panel.frameLocator("iframe");
    await expect(sample.locator("b").last()).toHaveText("common");
    await expect(sample.locator("span").last()).toHaveText(name);
    await button(panel, "Apply").click();
  }
  await button(page, "Clear all").click();
  await button(page, "Clear").click();
  await button(page, "Undo clear").click();
  await button(page, "Preview").click();
  const frame = page.frameLocator(".document-preview iframe");
  await expect(frame.locator("span")).toHaveText(["first.txt", "second.txt"]);
  await expect(frame.locator("b")).toHaveText(["common", "common"]);
});

test("CodeMirror suggests compatible plugins for file paste and drop, cancellation preserves code", async ({ app }) => {
  const page = await app.newPage(await app.createAccount("mdrop"));
  await createPlugin(page);
  await button(page, "Plugins").click();
  const code = page.locator(".document-code .cm-content");
  await code.click();
  await page.keyboard.insertText("before");
  const panel = page.locator(".plugin-library");
  for (const type of ["paste", "drop"]) {
    await code.evaluate((element, type) => {
      const data = new DataTransfer();
      data.items.add(new File(["example"], type + ".txt", { type: "text/plain" }));
      const options = { bubbles: true, cancelable: true };
      element.dispatchEvent(type === "paste"
        ? new ClipboardEvent(type, { ...options, clipboardData: data })
        : new DragEvent(type, { ...options, dataTransfer: data }));
    }, type);
    await panel.locator(".plugin-card").filter({ hasText: title }).click();
    await expect(panel.locator(".picker-file")).toHaveText(new RegExp(type + ".txt"));
    if (type === "paste") {
      await button(panel, "Cancel").click();
      await expect(code).toHaveText("before");
      await expect(panel).toBeHidden();
    } else {
      await button(panel, "Apply").click();
      await expect(code).toContainText("media:");
    }
  }
});
