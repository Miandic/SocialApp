import { expect, openChat, openEditorLibrary, showChats, test } from "./fixtures.js";

const button = (page, name) => page.getByRole("button", { name, exact: true });
const tab = (page, name) => page.getByRole("tab", { name, exact: true });
const options = page => page.locator(".cm-tooltip-autocomplete .cm-completionLabel");

async function open(page, template = false) {
  await showChats(page);
  await openChat(page, "Saved Messages");
  if (template) {
    await openEditorLibrary(page);
    await button(page, "Create sticker").click();
  } else {
    await button(page, "Code editor").click();
  }
  await expect(page.locator(".cm-content:visible")).toBeVisible();
}

async function replace(page, code) {
  await page.locator(".cm-content:visible").press("ControlOrMeta+a");
  await page.keyboard.insertText(code);
}

async function suggest(page, code, label) {
  await replace(page, code);
  await page.keyboard.press("Control+Space");
  await expect(options(page)).toContainText([label]);
}

for (const narrow of [false, true]) {
  const surface = narrow ? "narrow saved messages" : "desktop feed";
  test(`reselecting JavaScript after using the preview restores typing in ${surface}`, async ({ app }) => {
    const page = await app.newPage(await app.createAccount("jsfocus"), {
      viewport: narrow ? { width: 390, height: 800 } : { width: 1366, height: 800 },
      isMobile: narrow,
      hasTouch: narrow,
    });
    const activate = locator => narrow ? locator.tap() : locator.click();
    if (narrow) {
      await showChats(page);
      await openChat(page, "Saved Messages");
    }
    await openEditorLibrary(page);
    await button(page, "Added").click();
    await button(page.locator(".plugin-grid"), "Локальный счётчик").click();
    await button(page, "Apply").click();
    const js = tab(page, "JavaScript");
    const code = page.locator(".cm-content");
    await activate(js);
    await expect(code).toContainText("button.onclick");
    // CodeMirror renders only the visible lines of longer templates.
    const lastLine = code.locator(".cm-line").last();
    await page.keyboard.press("ControlOrMeta+End");
    await page.keyboard.press("Enter");
    await page.keyboard.type("// before");
    await expect(lastLine).toHaveText("// before");
    await button(page, "Preview").click();
    const counter = page.frameLocator('iframe[title="Preview"]').locator("button");
    await activate(counter);
    await expect(counter.locator("b")).toHaveText("1");
    await expect(js).toHaveAttribute("aria-selected", "true");
    await activate(js);
    // Send keys to the current focus. Locator.press would silently focus the editor.
    await expect(code).toBeVisible();
    await page.keyboard.type(" and after");
    await expect(lastLine).toHaveText("// before and after");
  });
}

test("the JS worker is lazy, distinguishes root from instance and reports non-blocking warnings", async ({ app }) => {
  const page = await app.newPage(await app.createAccount("jsworker"));
  const workers = () => page.workers().filter(worker => worker.url().includes("javascript.worker"));
  await open(page);
  await tab(page, "CSS").click();
  expect(workers()).toHaveLength(0);
  await tab(page, "JavaScript").click();
  await page.keyboard.type("plugin.");
  await expect(options(page)).toHaveText([
    "fetch", "openLink", "run", "websocket", "container", "events", "local", "media", "personal", "session", "shared",
  ]);
  expect(workers()).toHaveLength(1);
  await suggest(page, 'plugin.run("one", plugin => plugin.web', "websocket");
  await suggest(page, 'const socket = plugin.websocket("wss://example.org"); socket.se', "send");
  await suggest(page, 'plugin.websocket("wss://example.org").onmessage = event => event.da', "data");
  await suggest(page, "plugin.media.", "download");
  await expect(options(page)).toHaveText(["blob", "download", "info", "list", "pick", "url"]);
  await suggest(page, "plugin.container.", "popup");
  await suggest(page, "plugin.local.", "get");
  await expect(options(page)).toHaveText(["delete", "get", "set"]);
  await suggest(page, "plugin.personal.sub", "subscribe");
  await suggest(page, 'plugin.run("one", p => p.shared.subscribe("board", state => state.ver', "version");
  await suggest(page, "plugin.session.get().then(session => session.part", "participants");
  await suggest(page, "plugin.events.subscribe(0, page => page.sna", "snapshot");
  await suggest(page, 'plugin.run("one", (plugin) => { plugin.container.ex', "expand");
  await suggest(page, 'plugin.run("one", (plugin) => { plugin.media.pi', "pick");
  await suggest(page, 'plugin.run("one", (plugin) => { plugin.', "getElementById");
  await suggest(page, "const settings = {colorMode: 1}; settings.col", "colorMode");
  await suggest(page, "function wave() {} wav", "wave");
  await suggest(page, "Math.sq", "sqrt");
  await replace(page, 'plugin.run("one", plugin => plugin.getElementById("future")?.styel);');
  await expect(page.locator(".cm-js-warning")).toHaveText("styel");
  await expect(button(page, "Send")).toBeEnabled();
  await button(page, "Send").click();
  await expect(page.locator(".message iframe")).toHaveCount(1);
});

test("template methods have documentation, signatures, DOM, events and CSS completions", async ({ app }) => {
  const page = await app.newPage(await app.createAccount("jstemplate"));
  await open(page, true);
  await replace(page, '<button id="play" class="control"></button>');
  await tab(page, "JavaScript").click();
  await suggest(page, "const button = plugin.getE", "getElementById");
  await expect(page.locator(".cm-completionInfo")).toContainText("HTMLElement | null");
  await expect(page.locator(".cm-completionInfo")).toContainText('plugin.getElementById("play")');
  await page.keyboard.press("Enter");
  await page.keyboard.type("(");
  await expect(page.locator(".cm-signature strong")).toHaveText("name: string");
  await page.keyboard.type('"');
  await expect(options(page)).toContainText(["play"]);
  const prefix = 'const button = plugin.getElementById("play"); if (button) button.';
  await suggest(page, prefix + "style.col", "color");
  await suggest(page, prefix + 'addEventListener("cli', "click");
  await suggest(page, 'plugin.createElement("but', "button");
  await suggest(page, 'plugin.setHTML("#play", ', "{{id}}");
  await expect(page.locator(".cm-signature strong")).toHaveText("markup: string");
  await suggest(page, 'plugin.addCSS(".con', ".control");
  await suggest(page, 'plugin.addCSS(`.control { displ', "display");
  await suggest(page, "const label = {{text}}; label.toUpper", "toUpperCase");
  await suggest(page, "const speed = {{speed}}; speed.toFix", "toFixed");
  await suggest(page, 'const label = "{{speed}}"; label.toUpper', "toUpperCase");
});

test("local names follow each insertion and HTML edits", async ({ app }) => {
  const page = await app.newPage(await app.createAccount("jslocal"));
  await open(page);
  const html = id => `<button data-df="a" id="a-${id}" class="a-control"></button>
    <button data-df="b" id="b-play" class="b-control b-extra"></button>`;
  await replace(page, html("play"));
  await tab(page, "JavaScript").click();
  const run = id => `plugin.run("${id}", (plugin) => { plugin.`;
  for (const id of ["a", "b"]) {
    await suggest(page, run(id) + 'getElementById("', "play");
    await expect(options(page)).toHaveText(["play"]);
    await suggest(page, run(id) + 'querySelector("#', "#play");
    await suggest(page, run(id) + 'querySelectorAll(".', ".control");
    await suggest(page, run(id) + 'className("', "control");
    await expect(options(page)).toHaveText(id === "a" ? ["control"] : ["control", "extra"]);
  }
  await tab(page, "HTML").click();
  await replace(page, html("stop") + '<span data-df="a-child" id="a-child-x:y"></span>');
  await tab(page, "JavaScript").click();
  await suggest(page, run("a") + 'id("', "stop");
  await expect(options(page)).toHaveText(["stop"]);
  await suggest(page, run("b") + 'setHTML("#', "#play");
  await expect(options(page)).not.toContainText(["#stop"]);
  const alias = 'plugin.run("a", local => ';
  await suggest(page, alias + 'document.getElementById("', "a-stop");
  await suggest(page, alias + 'document.querySelector("#b', "#b-play");
  await suggest(page, alias + 'obj.run("b", () => local.id("', "stop");
  await expect(options(page)).toHaveText(["stop"]);
  const nested = run("a") + 'run("child", child => child.querySelector("#';
  await suggest(page, nested, "#x\\:y");
  await page.keyboard.press("Enter");
  await expect(page.locator(".cm-content")).toHaveText(nested + "x\\\\:y");
});

test("typing and native suggestions work while the worker is loading", async ({ app }) => {
  const page = await app.newPage(await app.createAccount("jsslow"));
  await open(page);
  const pending = Promise.withResolvers();
  await page.route(/\/javascript\.worker(?:-[\w-]+)?\.js(?:\?|$)/, (route) => pending.resolve(route));
  await tab(page, "JavaScript").click();
  const route = await pending.promise;
  await page.keyboard.type("const slowValue = 1; slowV");
  await expect(options(page)).toContainText(["slowValue"]);
  await page.keyboard.press("Enter");
  await expect(page.locator(".cm-content")).toHaveText("const slowValue = 1; slowValue");
  await route.abort();
  await suggest(page, "{{sp", "{{speed}}");
});
