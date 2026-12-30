import {
  composer,
  createDirectChat,
  expect,
  messages,
  openChat,
  openEditorLibrary,
  pluginApi,
  reloadSignedIn,
  showChats,
  test,
} from "./fixtures.js";

const field = { name: "caption", type: "String", label: "Label", initial: "Начальное значение" };
const source = {
  kind: "Block",
  uniforms: [field],
  html: '<b id="note">{{caption}}</b>',
  css: "#note { color: lime; }",
  js: 'plugin.getElementById("note").title = {{caption}};',
  resources: [],
};

async function release(api, name, changes = {}) {
  const id = await api("POST", "", { name, source: { ...source, ...changes }, release: true });
  return api("GET", "/" + id);
}

const choose = (api, version_id, status) => api("PUT", "/default", { version_id }, status);

test("quick input follows only compatible versions pinned by this user", async ({ app, request }) => {
  const author = await pluginApi(request, await app.createAccount("maker"));
  const user = await pluginApi(request, await app.createAccount("reader"));
  const first = await release(author, "Заметка");
  const path = "/" + first.id;
  const pin = (version_id) => user("PUT", path + "/library", { version_id });
  const standard = await user("GET", "/default");
  expect(standard).toMatchObject({ kind: "Inline", html: "{{text}}" });
  await choose(user, first.version_id, 422);
  await pin(first.version_id);
  await choose(user, first.version_id);
  expect(await author("GET", "/default")).toEqual(standard);
  expect(await user("GET", "/default")).toEqual(source);

  for (const changes of [
    { kind: "Modifier", html: "{{selection}} {{caption}}" },
    { uniforms: [field, { ...field, name: "other" }] },
    { uniforms: [{ ...field, type: "Boolean", initial: true }] },
    { html: "No input", js: "" },
    { html: "{{text}} {{color}}", js: "", uniforms: [] },
  ]) {
    const invalid = await release(user, "Не подходит", changes);
    expect(invalid.supports_quick_input).toBe(false);
    await choose(user, invalid.version_id, 422);
  }
  expect(await user("GET", "/default")).toEqual(source);

  const update = async (version) => {
    const { revision } = await author("GET", path);
    await author("PUT", path, { name: first.name, revision, source: version, release: true });
    return (await author("GET", path)).versions[0].id;
  };
  const second = { ...source, kind: "Inline", html: '<span id="note"></span>' };
  const v2 = await update(second);
  await choose(user, v2, 422);
  expect(await user("GET", "/default")).toEqual(source);
  await pin(v2);
  expect(await user("GET", "/default")).toEqual(second);
  await pin(await update({ ...source, uniforms: [field, { ...field, name: "extra" }] }));
  expect(await user("GET", "/default")).toEqual(standard);
  await pin(first.version_id);
  expect(await user("GET", "/default")).toEqual(standard);
  await choose(user, first.version_id);
  await user("DELETE", path + "/library");
  expect(await user("GET", "/default")).toEqual(standard);
});

async function settings(page) {
  await page.locator('header [data-page="profile"]').click();
  await page.getByText("Settings", { exact: true }).click();
  const select = page.locator(".profile-settings #quick-plugin");
  await expect(select).toHaveAccessibleName("Default plugin");
  return select;
}

async function saved(page) {
  await showChats(page);
  await openChat(page, "Saved Messages");
}

test("profile selects a single string template for Enter, editing and reset", async ({ app, request }) => {
  const account = await app.createAccount("style");
  const api = await pluginApi(request, account);
  const note = await release(api, "Заметка");
  await release(api, "Выделение", { kind: "Modifier", html: "{{selection}} {{caption}}" });
  const page = await app.newPage(account, { viewport: { width: 390, height: 844 } });
  const select = await settings(page);
  await expect(select.locator("option:checked")).toHaveText(/Стандартный текст v1/);
  const initial = await select.inputValue();
  const standard = await api("GET", "/default");
  await expect(select.locator("option")).toHaveCount(5);
  await expect(select.locator("option").filter({ hasText: "Выделение" })).toHaveCount(0);
  await select.selectOption(note.version_id);
  await expect(select).toHaveValue(note.version_id);
  await reloadSignedIn(page);
  await expect(await settings(page)).toHaveValue(note.version_id);

  await saved(page);
  const text = 'Привет <b> & "мир" 🌱';
  await composer(page).fill(text);
  await composer(page).press("Enter");
  const output = messages(page).first().frameLocator("iframe").locator("b");
  await expect(output).toHaveText(text);
  await expect(output).toHaveAttribute("title", text);
  await expect(output).toHaveCSS("color", "rgb(0, 255, 0)");
  await expect(composer(page)).toBeEmpty();

  await composer(page).fill("Черновик");
  await openEditorLibrary(page);
  const code = page.locator(".cm-content");
  await expect(code).toBeInViewport();
  await expect(code).toBeEditable();
  await expect(code).toContainText("Черновик</b>");
  await page.getByRole("tab", { name: "CSS" }).click();
  await expect(code).toContainText("color: lime");
  await page.getByRole("tab", { name: "JavaScript" }).click();
  await expect(code).toContainText('title = "Черновик"');
  await page.getByRole("button", { name: "Plugins" }).click();
  await page.getByRole("button", { name: "Return to text" }).click();
  await expect(composer(page)).toHaveText("Черновик");

  await page.getByRole("button", { name: "Back to chats" }).click();
  const peer = await app.createAccount("peer");
  const reader = await app.newPage(peer);
  await createDirectChat(page, peer);
  await expect(composer(page)).toBeEmpty();
  await composer(page).fill("Личное сообщение");
  await composer(page).press("Enter");
  await expect(output).toHaveAttribute("title", "Личное сообщение");
  await showChats(reader);
  await openChat(reader, account.username);
  const incoming = messages(reader).frameLocator("iframe[inert]").locator("b");
  await expect(incoming).toHaveText("Личное сообщение");
  await expect(incoming).not.toHaveAttribute("title");
  await expect(incoming).toHaveCSS("color", "rgb(0, 255, 0)");

  await (await settings(page)).selectOption(initial);
  await expect.poll(() => api("GET", "/default")).toEqual(standard);
  await saved(page);
  await expect(composer(page)).toHaveText("Черновик");
  await composer(page).fill("Без стиля");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  const plain = messages(page).last().frameLocator("iframe");
  await expect(plain.locator("body")).toHaveText("Без стиля");
  await expect(plain.locator("b")).toHaveCount(0);
  await expect(output).toHaveText(text);
});

test("changing the default in the profile preserves an edited post and applies to the next text", async ({ app, request }) => {
  const account = await app.createAccount("profilepost");
  const api = await pluginApi(request, account);
  const note = await release(api, "Заметка");
  const page = await app.newPage(account);
  const field = page.locator("#post-content");
  const code = page.locator(".cm-content");
  await field.fill("draft");
  await openEditorLibrary(page);
  await code.press("End");
  await page.keyboard.insertText("!");
  await expect(code).toHaveText("draft!");
  await (await settings(page)).selectOption(note.version_id);
  await expect.poll(() => api("GET", "/default")).toEqual(source);
  await page.getByRole("button", { name: "Feed", exact: true }).click();
  await expect(code).toHaveText("draft!");
  await page.getByRole("button", { name: "Return to text" }).click();
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await field.fill("next");
  await page.getByRole("button", { name: "Code editor" }).click();
  await expect(code).toContainText("next</b>");
  await page.getByRole("button", { name: "Return to text" }).click();
  await page.getByRole("button", { name: "Post", exact: true }).click();
  const output = page.locator(".post-card").frameLocator("iframe").locator("b");
  await expect(output).toHaveText("next");
  await expect(output).toHaveAttribute("title", "next");
});

test("changes reach an open chat and invalid code never clears or publishes the draft", async ({
  app,
  request,
}) => {
  const account = await app.createAccount("validate");
  const api = await pluginApi(request, account);
  const broken = await release(api, "Ошибка", { js: "const x = ;" });
  const page = await app.newPage(account);
  await saved(page);
  await composer(page).fill("Не терять");
  const refresh = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/plugins/default") &&
      response.request().method() === "GET" &&
      response.status() === 200,
  );
  await choose(api, broken.version_id);
  await refresh;
  await composer(page).press("Enter");
  await expect(page.locator(".toast")).toContainText("JavaScript");
  await expect(composer(page)).toHaveText("Не терять");
  await expect(messages(page)).toHaveCount(0);
  await page.getByRole("button", { name: "Code editor" }).click();
  await expect(page.getByRole("button", { name: "Send" })).toBeDisabled();
  await expect(page.locator(".document-composer [role=alert]")).toContainText("JavaScript");
});
