import { expect, login, pluginApi, test } from "./fixtures.js";

const button = (page, name) => page.getByRole("button", { name, exact: true });

async function openSearch(page) {
  await button(page, "Search").click();
  const input = page.getByRole("searchbox", { name: "Users and plugins" });
  await expect(input).toBeFocused();
  return input;
}

test("search respects release boundaries and matches names literally across accounts", async ({ app, request }) => {
  const author = await app.createAccount("lookup");
  const viewer = await app.createAccount("reader");
  const owner = await pluginApi(request, author);
  const marker = author.username.slice(-8);
  const data = {
    name: "Облако_" + marker,
    description: "Небо " + marker,
    source: { kind: "Inline", html: "<b>source-" + marker + "</b>", css: "", js: "" },
    release: true,
  };
  const path = "/" + await owner("POST", "", data);
  await owner("PUT", path, { ...data, revision: 1 });
  await owner("PUT", path, { ...data, revision: 2, name: "draft-" + marker, release: false });
  await owner("POST", "", { ...data, release: false });
  const removed = await owner("POST", "", data);
  await owner("DELETE", "/" + removed);

  expect((await request.get("/api/search?q=test")).status()).toBe(401);
  // The profile update path must not shadow the valid handle @profile.
  const reserved = await request.get("/api/users/profile");
  expect([200, 404]).toContain(reserved.status());
  if (reserved.ok()) expect((await reserved.json()).username).toBe("profile");
  const session = await request.post("/api/auth/login", {
    data: { login: viewer.username, password: viewer.password },
  });
  const headers = { Authorization: "Bearer " + (await session.json()).access_token };
  const lookup = async (q) => {
    const response = await request.get("/api/search", { params: { q }, headers });
    expect(response.status()).toBe(200);
    return response.json();
  };
  const results = await lookup("  @" + author.username.toUpperCase() + "  ");
  expect(results.users).toHaveLength(1);
  expect(results.users[0]).toEqual({ id: author.id, username: author.username, display_name: null, avatar_url: null });
  expect(results.plugins).toHaveLength(1);
  expect(results.plugins[0]).toMatchObject({ name: data.name, username: author.username, version: 2 });
  for (const field of ["draft", "html", "css", "js", "uniforms", "resources"]) {
    expect(results.plugins[0]).not.toHaveProperty(field);
  }
  expect((await lookup(data.name.toUpperCase())).plugins).toEqual(results.plugins);
  expect((await lookup(data.description.toUpperCase())).plugins).toEqual(results.plugins);
  for (const q of ["draft-" + marker, "source-" + marker, author.email, "Облако%" + marker, "  ", "@"]) {
    expect(await lookup(q)).toEqual({ users: [], plugins: [], has_more: false });
  }
});

test("global search opens people by display name, handles paging and preserves drafts on Escape", async ({ app }) => {
  const account = await app.createAccount("display");
  const page = await app.newPage(account, { viewport: { width: 360, height: 760 } });
  await button(page, "Profile").click();
  await expect(page).toHaveURL(new RegExp("/#/users/" + account.username + "$"));
  await button(page, "Edit profile").click();
  const displayName = "Весна " + account.username.slice(-8);
  await page.locator('#edit-form [name="display_name"]').fill(displayName);
  await button(page, "Save").click();
  await expect(page.getByRole("heading", { name: displayName })).toBeVisible();

  await button(page, "Feed").click();
  const draft = page.getByRole("textbox", { name: "Write a post" });
  await draft.fill("Unsent text");
  const input = await openSearch(page);
  await input.fill("@diffract");
  const dialog = page.getByRole("dialog", { name: "Search" });
  const cards = dialog.getByRole("region", { name: "Plugins" }).getByRole("link");
  await expect(cards).toHaveCount(8);
  await button(dialog, "Show more").click();
  await expect(cards).toHaveCount(16);
  await button(dialog, "Show more").click();
  await expect(cards).toHaveCount(22);
  await expect(button(dialog, "Show more")).toHaveCount(0);
  expect(new Set(await cards.evaluateAll(links => links.map(link => link.href))).size).toBe(22);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(draft).toHaveText("Unsent text");

  await openSearch(page);
  await input.fill(displayName.toLowerCase());
  const person = dialog.getByRole("link", { name: new RegExp(displayName) });
  await expect(person).toBeVisible();
  await input.press("ArrowDown");
  await expect(person).toBeFocused();
  await person.press("Enter");
  await expect(page.getByRole("heading", { name: displayName })).toBeVisible();
  await expect(dialog).toHaveCount(0);
  await openSearch(page);
  await input.fill("рАдУгА");
  await expect(cards.first()).toContainText("Радуга");
  await input.press("Enter");
  await expect(page.locator(".plugin-overview h1")).toHaveText("Радуга");
  await button(page, "Back").click();
  await expect(page).toHaveURL(new RegExp("/#/users/" + account.username + "$"));
  await expect(page.getByRole("heading", { name: displayName })).toBeVisible();
});

test("a profile link works after login, reload, copy, posting and browser navigation", async ({ app, baseURL }) => {
  const author = await app.createAccount("shared");
  const viewer = await app.createAccount("guest");
  const page = await app.newPage();
  const url = baseURL + "/#/users/" + author.username;
  await page.goto(url);
  await login(page, viewer);
  const heading = page.getByRole("heading", { name: author.username });
  await expect(heading).toBeVisible();
  await page.reload();
  await expect(heading).toBeVisible();
  await page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", { value: { writeText: text => { window.copied = text; } } });
  });
  await button(page, "Copy profile link").click();
  expect(await page.evaluate(() => window.copied)).toBe(url);
  await button(page, "Feed").click();
  // The author's link must still work beyond the document's 180-character preview.
  const intro = "<b>Текст & ссылка</b> " + "а".repeat(180);
  const field = page.getByRole("textbox", { name: "Write a post" });
  await field.fill(intro);
  await field.press("End");
  await field.press("Enter");
  await page.keyboard.insertText("Автор " + url + "!");
  const published = page.waitForRequest("**/api/posts");
  await button(page, "Post").click();
  const { document } = (await published).postDataJSON();
  expect(document.html).toContain(url);
  expect(document.preview).not.toContain(url);
  await expect(page.locator(".post-body")).toContainText(intro);
  const link = page.getByRole("link", { name: "@" + author.username });
  await expect(link).toHaveAttribute("href", url);
  await link.click();
  await expect(heading).toBeVisible();
  await page.goBack();
  await expect(link).toBeVisible();
  await page.goForward();
  await expect(heading).toBeVisible();
});

test("a superseded query cannot overwrite results, failed searches retry and empty results clear", async ({ app }) => {
  const page = await app.newPage(await app.createAccount("typing"));
  const input = await openSearch(page);
  const started = Promise.withResolvers();
  const resume = Promise.withResolvers();
  await page.route(/\/api\/search\?q=delayed/, async route => {
    started.resolve();
    await resume.promise;
    await route.fulfill({ json: { users: [], plugins: [], has_more: false } });
  });
  await input.fill("delayed");
  await started.promise;
  await input.fill("diffract");
  const first = page.getByRole("dialog").getByRole("link").first();
  try {
    await expect(first).toContainText("@diffract");
  } finally {
    resume.resolve();
  }
  await page.route(/\/api\/search\?q=missing/, route => route.fulfill({ status: 503 }), { times: 1 });
  await input.fill("missing_username_483557");
  await button(page, "Retry").click();
  await expect(page.getByText("No results found")).toBeVisible();
  await input.clear();
  await expect(page.getByText("No results found")).toHaveCount(0);
  await expect(first).toHaveCount(0);
});
