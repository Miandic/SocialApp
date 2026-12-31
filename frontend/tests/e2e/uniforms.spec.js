import { expect, test, openChat, openEditorLibrary, showChats } from "./fixtures.js";
import { applyTemplate, describeTemplate } from "../../src/plugins/templates.js";
import { referenceIssue, schemaError, validValue } from "../../src/plugins/uniforms.js";

const button = (page, name) => page.getByRole("button", { name, exact: true });
const tab = (page, name) => page.getByRole("tab", { name, exact: true });
const start = { from: 0, to: 0 };
const blank = { html: "", css: "", js: "" };
const title = { name: "title", label: "Заголовок", type: "String", initial: "" };

test("uniform names, types, enum values and numeric controls validate independently", () => {
  for (const name of ["id", "selection", "12a", "has space", "bad-name", ""]) {
    expect(schemaError([{ ...title, name }])).toBeTruthy();
  }
  expect(schemaError([title, title])).toBeTruthy();
  expect(schemaError([title, { ...title, name: "subtitle" }])).toBeNull();
  const number = { ...title, type: "Float", control: "number", initial: -123456.75 };
  expect(schemaError([number])).toBeNull();
  expect(validValue(number, 123456.00001)).toBe(true);
  expect(validValue(number, Infinity)).toBe(false);
  expect(validValue({ ...number, type: "Integer" }, 0.3)).toBe(false);
  const slider = { ...number, control: "range", min: -1, max: 1, step: 0.1, initial: 0.3 };
  expect(schemaError([slider])).toBeNull();
  for (const initial of [0.35, -1.1, 1.1]) expect(schemaError([{ ...slider, initial }])).toBeTruthy();
  const option = { label: "Влево", value: "left" };
  const choice = { ...title, type: "Enum", options: [option], initial: option.value };
  expect(schemaError([choice])).toBeNull();
  expect(schemaError([{ ...choice, options: [option, option] }])).toBeTruthy();
  expect(validValue(choice, option.label)).toBe(false);
  expect(referenceIssue({ css: "\n  {{other}}" }, [title])).toMatchObject({ tab: "css", line: 2, column: 3 });
});

test("insertion formats data once, keeps JS types and handles legacy schema values", () => {
  const template = describeTemplate({
    uniforms: [
      title,
      { name: "size", type: "Integer", initial: 1, label: "Размер", min: 1, max: 4, step: 1 },
      { name: "side", type: "Enum", options: ["left", "right"], label: "Сторона", initial: "left" },
      { name: "active", type: "Boolean", initial: false, label: "Активен" },
    ],
    html: '<div title="{{title}}">{{title}}</div>',
    css: ".card { padding: {{size}}px; text-align: {{side}}; } .card::before { content: {{title}}; }",
    js: "const data = [{{title}}, {{size}}, {{side}}, {{active}}];",
  });
  const values = { title: '<b>"{{size}}"</b>', size: 2, side: "right", active: true };
  const { source } = applyTemplate(blank, start, template, values);
  expect(source.html).toContain("&lt;b&gt;&quot;{{size}}&quot;&lt;/b&gt;");
  expect(source.html).not.toContain("<b>");
  expect(source.css).toContain("padding: 2px; text-align: right;");
  expect(source.css).not.toContain("<b>");
  expect(source.js).toContain(', 2, "right", true]');
  expect(() => applyTemplate(blank, start, template, { ...values, size: 2.5 })).toThrow("Размер");
  expect(() =>
    applyTemplate(blank, start, { ...template, html: '<b onclick="{{title}}"></b>' }, values),
  ).toThrow("onclick");
});

async function library(page) {
  await showChats(page);
  await openChat(page, "Saved Messages");
  await openEditorLibrary(page);
}

async function startPlugin(page, name) {
  await library(page);
  await button(page, "Create sticker").click();
  await page.getByLabel("Title", { exact: true }).fill(name);
  await tab(page, "Uniforms").click();
}

async function add(page, name, label, type, initial) {
  await button(page, "+ Add parameter").click();
  const form = page.locator(".uniform-form");
  await form.getByLabel("Name", { exact: true }).fill(name);
  await form.getByRole("combobox", { name: "Type", exact: true }).selectOption(type);
  await form.getByLabel("Label", { exact: true }).fill(label);
  if (initial !== undefined) await form.getByLabel("Default").fill(initial);
  return form;
}

async function write(page, language, code) {
  await tab(page, language).click();
  await page.locator(".plugin-page .cm-content").press("ControlOrMeta+a");
  await page.keyboard.insertText(code);
}

test("authors rename parameters across tabs, get completions and see undeclared fields", async ({ app }) => {
  const page = await app.newPage(await app.createAccount("rename"), {
    viewport: { width: 390, height: 844 },
  });
  await startPlugin(page, "Поля");
  await add(page, "heading", "Заголовок", "String", "Пример");
  await write(page, "HTML", "<b>{{heading}}</b>");
  await write(page, "CSS", "b::before { content: {{heading}}; }");
  await write(page, "JavaScript", "const value = {{heading}};");
  await tab(page, "Uniforms").click();
  await page.locator(".uniform-summary [aria-expanded]").click();
  await page.getByLabel("Name", { exact: true }).fill("title");
  for (const language of ["JavaScript", "CSS", "HTML"]) {
    await tab(page, language).click();
    const editor = page.locator(".plugin-page .cm-content");
    await expect(editor).toContainText("{{title}}");
    await expect(editor).not.toContainText("{{heading}}");
    await editor.press("ControlOrMeta+End");
    await page.keyboard.type("{{ti");
    await expect(page.locator(".cm-tooltip-autocomplete")).toContainText("{{title}}");
    await page.keyboard.press("Escape");
    await editor.press("ControlOrMeta+z");
  }
  await write(page, "HTML", "<b>{{missing}}</b>");
  await expect(page.getByRole("alert")).toContainText("{{missing}}");
  await expect(page.locator(".cm-lintRange-error")).toBeVisible();
  await expect(button(page, "Release v1")).toBeDisabled();
  await tab(page, "Uniforms").click();
  await button(page, "Delete parameter title").click();
  await expect(page.locator(".uniform-row")).toHaveCount(0);
});

test("a released scheme works on another device with two texts, unrestricted numbers, slider and Enum", async ({
  app,
}) => {
  const account = await app.createAccount("fields");
  const author = await app.newPage(account);
  const other = await app.newPage(account, { viewport: { width: 390, height: 844 } });
  if (process.env.E2E_ENCRYPTED_WEB_CHAT === "true") {
    await author.locator("#approve-device-btn").click();
    await expect(other.locator("#device-pending-status")).toBeHidden();
    await other.locator("#dismiss-sync-banner").click();
  }
  await startPlugin(author, "Виджет");
  await add(author, "title", "Заголовок", "String", "Привет");
  await add(author, "body", "Описание поля", "String", "Текст");
  await add(author, "value", "Число", "Float", "-35.75");
  const slider = await add(author, "size", "Размер", "Integer", "14");
  await slider.getByLabel("Input method").selectOption("range");
  await slider.getByLabel("Minimum").fill("10");
  await slider.getByLabel("Maximum").fill("24");
  await slider.getByLabel("Step").fill("2");
  const choice = await add(author, "side", "Сторона", "Enum");
  await choice.getByLabel("Option name").fill("Слева");
  await choice.getByLabel("Value").fill("left");
  await button(choice, "+ Add option").click();
  await choice.getByLabel("Option name").last().fill("Справа");
  await choice.getByLabel("Value").last().fill("right");
  await choice.getByLabel("Default").selectOption("right");
  await add(author, "enabled", "Показывать", "Boolean");
  await add(author, "tone", "Оттенок", "Color", "#123456");
  await write(author, "HTML", '<b id="name">{{title}}</b><span id="output"></span>');
  await write(author, "CSS", "b {color: {{tone}}; font-size: {{size}}px; text-align: {{side}};}");
  await write(
    author,
    "JavaScript",
    'plugin.getElementById("output").textContent = [{{body}}, {{value}} + 1, {{enabled}}, "{{side}}"].join("|");',
  );
  const preview = author.frameLocator('iframe[title="Preview"]');
  await expect(preview.locator("span")).toHaveText("Текст|-34.75|false|right");
  await button(author, "Save draft").click();
  await button(author, "Виджет").click({ button: "right" });
  await button(author, "Edit draft").click();
  await expect(preview.locator("b")).toHaveText("Привет");
  await button(author, "Release v1").click();
  await expect(author.locator(".plugin-page")).toHaveCount(0);
  await library(other);
  await button(other, "Виджет").click();
  const panel = other.locator(".plugin-library");
  const number = panel.getByLabel("Число");
  for (const name of ["min", "max"]) expect(await number.getAttribute(name)).toBeNull();
  await expect(number).toHaveAttribute("step", "any");
  await number.fill("-12345.625");
  await panel.getByLabel("Заголовок").fill("<i>Буквально</i>");
  const text = 'Он сказал "Привет" <strong> {{title}}';
  await panel.getByLabel("Описание поля").fill(text);
  await panel.getByLabel("Сторона").selectOption({ label: "Слева" });
  await panel.getByLabel("Показывать").check();
  await panel.getByRole("slider").press("End");
  await button(panel, "Apply").click();
  await expect(other.locator(".uniform")).toHaveCount(0);
  await button(other, "Send").click();
  const frame = other.frameLocator(".message iframe");
  await expect(frame.locator("b")).toHaveText("<i>Буквально</i>");
  await expect(frame.locator("i")).toHaveCount(0);
  await expect(frame.locator("b")).toHaveCSS("font-size", "24px");
  await expect(frame.locator("b")).toHaveCSS("color", "rgb(18, 52, 86)");
  await expect(frame.locator("span")).toHaveText(text + "|-12344.625|true|left");
});
