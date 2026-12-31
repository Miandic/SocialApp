import {
  composer,
  expect,
  messages,
  openChat,
  pluginApi,
  reloadSignedIn,
  showChats,
  test,
} from "./fixtures.js";
import { applyTemplate, describeTemplate } from "../../src/plugins/templates.js";
import { isMedia } from "../../src/plugins/uniforms.js";
import { localMedia } from "../../src/plugins/media/resources.js";

const button = (page, name) => page.getByRole("button", { name, exact: true });
const code = (page) => page.locator(".cm-content");
const animated = ["Радуга", "Волна по буквам", "Печатная машинка"];
const sample = "Я 👩‍💻 е\u0301";

async function saved(page) {
  await showChats(page);
  await openChat(page, "Saved Messages");
}

async function apply(page, name) {
  await button(page, "Plugins").click();
  await button(page, "Added").click();
  await button(page.locator(".plugin-grid"), name).click();
  await button(page, "Apply").click();
  await expect(page.locator(".plugin-library")).toBeHidden();
}

test("new libraries share stable public versions, with independent pins and no publisher permissions", async ({
  app,
  request,
}) => {
  const account = await app.createAccount("starter");
  const user = await pluginApi(request, account);
  const other = await pluginApi(request, await app.createAccount("pins"));
  const library = await user("GET");
  const standard = library.find((item) => item.is_default);
  expect(library).toHaveLength(23);
  expect(library.filter((item) => item.is_default)).toHaveLength(1);
  expect(standard).toMatchObject({
    name: "Стандартный текст",
    username: "diffract",
    supports_quick_input: true,
  });
  expect(library.map((item) => item.version_id)).toEqual((await other("GET")).map((item) => item.version_id));
  expect(library.filter((item) => item.supports_quick_input).map((item) => item.name)).toEqual([
    standard.name,
    ...animated.map((name) => name + " (текст)"),
  ]);
  for (const item of library) {
    expect(item.author_id).toBe(standard.author_id);
    expect(item).not.toHaveProperty("js");
    const detail = await user("GET", "/" + item.id);
    const releases = item.name === "Локальный счётчик" ? [2, 1] : [1];
    expect(detail.versions).toMatchObject(releases.map(version => ({ version, stable: true })));
    expect(detail.versions[0].id).toBe(item.version_id);
    const source = await user("GET", "/" + item.id + "/versions/" + item.version_id);
    const template = describeTemplate(source);
    const values = Object.fromEntries(
      template.fields.map(field => {
        if (!isMedia(field.type)) return [field.name, field.type === "String" ? sample : field.initial];
        const type = { Image: "image/png", Audio: "audio/mpeg", Video: "video/mp4", File: "text/plain" }[field.type];
        return [field.name, [localMedia(new File([sample], "sample", { type }))]];
      }),
    );
    const html = source.kind === "Modifier" ? sample : "";
    const insertion = applyTemplate(
      { html, css: "", js: "" },
      { from: 0, to: html.length },
      template,
      values,
    );
    expect(insertion.source.html).not.toContain("{{");
    expect(insertion.source.html).not.toBe("");
  }
  await user("DELETE", "/" + standard.id, undefined, 404);
  await user(
    "PUT",
    "/" + standard.id + "/versions/" + standard.version_id + "/stable",
    { stable: false },
    404,
  );
  const first = library.find((item) => item.name === "Радуга (текст)");
  await user("PUT", "/default", { version_id: first.version_id });
  await user("DELETE", "/" + first.id + "/library");
  expect((await user("GET")).find((item) => item.is_default).id).toBe(standard.id);
  await user("DELETE", "/" + standard.id + "/library");
  expect(await user("GET", "/default")).toBeNull();
  const fresh = await pluginApi(request, account);
  expect(await fresh("GET")).toHaveLength(21);
  expect(await other("GET")).toHaveLength(23);
  const page = await app.newPage(account);
  await saved(page);
  await composer(page).fill("Без плагина");
  await composer(page).press("Enter");
  await expect(messages(page)).toContainText("Без плагина");
  await expect(messages(page).locator("iframe")).toHaveCount(0);
});

test("local and shared starter counters persist separately across two accounts", async ({ app }) => {
  const author = await app.createAccount("counters");
  const writer = await app.newPage(author);
  const reader = await app.newPage(await app.createAccount("clicks"));
  const frame = page => page.frameLocator(".post-card iframe:not([inert])");
  const local = page => frame(page).getByRole("button", { name: /^Нравится/ });
  const shared = page => frame(page).getByRole("button", { name: /^Вместе/ });

  await button(writer, "Code editor").click();
  await apply(writer, "Локальный счётчик");
  await apply(writer, "Общий счётчик");
  await button(writer, "Post").click();
  await local(writer).click();
  await expect(local(writer)).toHaveText("Нравится 1");
  await expect(shared(writer)).toBeEnabled();

  await reader.goto("/#/users/" + author.username);
  await button(reader.locator(".post-card"), "Run").click();
  await expect(local(reader)).toHaveText("Нравится 0");
  await shared(reader).click();
  await expect(shared(writer)).toHaveText("Вместе 1");
  await Promise.all([shared(reader).click(), shared(writer).click()]);
  for (const page of [writer, reader]) await expect(shared(page)).toHaveText("Вместе 3");

  await reloadSignedIn(writer);
  await expect(local(writer)).toHaveText("Нравится 1");
  await expect(local(reader)).toHaveText("Нравится 0");
  await expect(shared(writer)).toHaveText("Вместе 3");
});

test("selected markup and combined effects survive editing, preview, sending and reload", async ({ app }) => {
  const page = await app.newPage(await app.createAccount("combine"));
  await saved(page);
  await composer(page).fill(sample);
  await composer(page).press("ControlOrMeta+a");
  await expect(page.locator("#fmt-menu")).toHaveCount(0);
  await button(page, "Code editor").click();
  await apply(page, "Жирный");
  for (const name of animated) {
    await code(page).press("ControlOrMeta+a");
    await apply(page, name);
  }
  await button(page, "Preview").click();
  const preview = page.frameLocator('iframe[title="Preview"]').locator("strong");
  await expect(preview).toHaveText(sample);
  await button(page, "Send").click();
  const strong = messages(page).frameLocator("iframe").locator("strong");
  await expect(strong).toHaveText(sample);
  await reloadSignedIn(page);
  await saved(page);
  await expect(strong).toHaveText(sample);
  const effects = await strong.evaluate((root) =>
    root.getAnimations({ subtree: true }).map(({ effect }) => {
      const frame = effect.getKeyframes()[0];
      return ["transform", "color", "opacity"].find((key) => key in frame);
    }),
  );
  for (const name of ["transform", "color", "opacity"]) {
    expect(effects.filter((effect) => effect === name)).toHaveLength(3);
  }
});

test("quick effects preserve line breaks and emoji clusters on a narrow screen", async ({ app, request }) => {
  const account = await app.createAccount("glyphs");
  const api = await pluginApi(request, account);
  const library = await api("GET");
  const page = await app.newPage(account, { viewport: { width: 390, height: 844 } });
  for (const name of animated) {
    const item = library.find((plugin) => plugin.name === name + " (текст)");
    await page.locator('header [data-page="profile"]').click();
    await page.getByText("Settings", { exact: true }).click();
    const select = page.getByRole("combobox", { name: "Default plugin" });
    await select.selectOption(item.version_id);
    await expect(select).toHaveValue(item.version_id);
    await saved(page);
    await composer(page).fill(sample);
    await composer(page).press("End");
    await composer(page).press("Shift+Enter");
    await page.keyboard.insertText("🇷🇺");
    await composer(page).press("Enter");
    await expect(messages(page)).toHaveCount(animated.indexOf(name) + 1);
    const root = messages(page).last().frameLocator("iframe").locator("body > span");
    await expect(root).toHaveText(sample + "\n🇷🇺", { useInnerText: true });
    await expect(root.locator("br")).toHaveCount(1);
    await expect(root.locator(":scope > span")).toHaveText(["Я", "👩‍💻", "е\u0301", "🇷🇺"]);
    expect(await root.evaluate((el) => el.getAnimations({ subtree: true }).length)).toBe(4);
  }
});

test("the typography modifiers compose through the same library workflow", async ({ app }) => {
  const page = await app.newPage(await app.createAccount("typography"));
  await saved(page);
  await composer(page).fill("Текст");
  await composer(page).press("ControlOrMeta+a");
  await button(page, "Code editor").click();
  await apply(page, "Жирный");
  for (const name of ["Подчёркнутый", "Зачёркнутый", "Шрифт", "Цвет текста", "Размер текста"]) {
    await code(page).press("ControlOrMeta+a");
    await apply(page, name);
  }
  await button(page, "Send").click();
  const body = messages(page).frameLocator("iframe").locator("body");
  const styled = body.locator("s u strong");
  await expect(styled).toHaveText("Текст");
  await expect(styled).toHaveCSS("color", "rgb(165, 180, 252)");
  await expect(styled).toHaveCSS("font-family", "serif");
  await expect(styled).toHaveCSS("font-size", "18.2px");
});

test("a modifier wraps a multiline selection inside an animated quick draft", async ({ app, request }) => {
  const account = await app.createAccount("lines");
  const api = await pluginApi(request, account);
  const wave = (await api("GET")).find((item) => item.name === "Волна по буквам (текст)");
  await api("PUT", "/default", { version_id: wave.version_id });
  const page = await app.newPage(account);
  await saved(page);
  await composer(page).fill("a < b");
  await composer(page).press("End");
  await composer(page).press("Shift+Enter");
  await page.keyboard.insertText("c & d");
  await composer(page).press("ControlOrMeta+a");
  await button(page, "Code editor").click();
  await apply(page, "Подчёркнутый");
  await button(page, "Send").click();
  const selection = messages(page).frameLocator("iframe").locator("u");
  await expect(selection).toHaveText("a < b\nc & d", { useInnerText: true });
  await expect(selection.locator("br")).toHaveCount(1);
});
