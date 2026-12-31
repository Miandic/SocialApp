import { expect, test, pluginApi, openChat, openEditorLibrary, showChats } from "./fixtures.js";

const release = {
  name: "Label",
  description: "Первая версия",
  source: {
    kind: "Inline",
    html: "<b>{{name}}</b>",
    css: "b { color: red }",
    js: "",
    uniforms: [{ name: "name", label: "Имя", initial: "Алиса", type: "String", htmlOnly: true }],
    resources: ["/image.png"],
  },
  release: true,
  stable: true,
};

const button = (page, name) => page.getByRole("button", { name, exact: true });
const pluginsTab = (page) => page.getByRole("tab", { name: "Plugins" });

test("only released plugins appear on profiles, likes survive releases and never duplicate", async ({
  app, request,
}) => {
  const author = await app.createAccount("profile");
  const owner = await pluginApi(request, author);
  const reader = await pluginApi(request, await app.createAccount("viewer"));
  const path = "/" + await owner("POST", "", { ...release, release: false });
  await owner("GET", path + "/overview", undefined, 404);
  await reader("POST", path + "/like", undefined, 404);
  expect((await request.get("/api/users/" + author.username + "/plugins")).status()).toBe(401);

  const page = await app.newPage(author);
  await page.locator('header [data-page="profile"]').click();
  await pluginsTab(page).click();
  await expect(page.getByText("No plugins yet")).toBeVisible();
  await owner("PUT", path, { ...release, revision: 1 });
  const likes = await Promise.all([reader("POST", path + "/like"), reader("POST", path + "/like")]);
  for (const result of likes) expect(result).toEqual({ like_count: 1, is_liked: true });
  await owner("PUT", path, { ...release, revision: 2, stable: false });
  await owner("PUT", path, { ...release, name: "Личный черновик", description: "Секрет", revision: 3, release: false });
  const detail = await reader("GET", path + "/overview");
  expect(detail).toMatchObject({ name: release.name, like_count: 1, is_liked: true, version: 2 });
  expect(detail.versions.map((v) => v.version)).toEqual([2, 1]);
  expect(detail).not.toHaveProperty("draft");
  await page.getByRole("tab", { name: "Posts" }).click();
  await pluginsTab(page).click();
  const cards = page.locator(".profile-plugins .plugin-card");
  await expect(cards).toHaveCount(1);
  await expect(cards).toContainText(release.name);
  await expect(cards).toContainText("v2");
  await cards.click();
  await expect(page.getByRole("heading", { name: release.name })).toBeVisible();
  await expect(page.locator(".plugin-overview")).not.toContainText("Секрет");
  await expect(button(page, "Like plugin")).toContainText("1");
  await button(page, "Like plugin").click();
  await expect(button(page, "Unlike plugin")).toContainText("2");
  await button(page, "Unlike plugin").click();
  await expect(button(page, "Like plugin")).toContainText("1");
  await owner("DELETE", path);
  await reader("GET", path + "/overview", undefined, 404);
  await reader("POST", path + "/like", undefined, 404);
  await button(page, "Back").click();
  await expect(page.getByText("No plugins yet")).toBeVisible();
});

test("post links open independent versions and preview values never enter the library", async ({
  app, request, baseURL,
}) => {
  const author = await app.createAccount("link");
  const viewer = await app.createAccount("pin");
  const owner = await pluginApi(request, author);
  const reader = await pluginApi(request, viewer);
  const id = await owner("POST", "", release);
  const path = "/" + id;
  const writer = await app.newPage(author);
  const page = await app.newPage(viewer, { viewport: { width: 375, height: 812 } });
  await writer.locator('header [data-page="profile"]').click();
  await pluginsTab(writer).click();
  await writer.getByRole("link", { name: release.name }).click();
  await writer.evaluate(() => {
    // Keep the system clipboard untouched.
    Object.defineProperty(navigator, "clipboard", { value: { writeText: text => { window.copied = text; } } });
  });
  await button(writer, "Copy link").click();
  const url = await writer.evaluate(() => window.copied);
  expect(url).toBe(baseURL + "/#/plugins/" + id);
  await button(writer, "Feed").click();
  await writer.getByRole("textbox", { name: "Write a post" }).fill("Пример " + url + "!");
  await button(writer, "Post").click();
  const post = writer.locator(".post-card");
  await expect(post.getByRole("link")).toHaveAttribute("href", url);
  await page.goto(url);
  await button(page, "Like plugin").click();
  await expect(button(page, "Unlike plugin")).toContainText("1");
  await owner("PUT", path, {
    ...release, revision: 1, stable: false,
    source: { ...release.source, html: "<i>{{name}}</i>" },
  });
  await page.reload();
  const code = page.locator(".release-code").getByRole("tabpanel");
  await expect(code).toHaveText("<i>{{name}}</i>");
  await expect(page.locator(".plugin-overview iframe")).toHaveCount(0);
  await expect(button(page, "Unlike plugin")).toContainText("1");
  await button(page, "Show all options →").click();
  await button(page, "v1 (stable)").click();
  await expect(code).toHaveText("<b>{{name}}</b>");
  await expect(page.locator(".plugin-overview")).toContainText("Use with caution");
  await button(page, "Preview").click();
  await page.getByLabel("Имя", { exact: true }).fill("Личное значение");
  await expect(page.frameLocator('iframe[title="Preview"]').locator("b")).toHaveText("Личное значение");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await button(page, "Add to library").click();
  await expect(button(page, "In library")).toBeVisible();
  const added = await reader("GET", path);
  expect(added.version).toBe(1);
  expect(await reader("GET", path + "/versions/" + added.version_id)).toEqual(release.source);
  await button(page, "v2").click();
  await expect(button(page, "Select v2")).toBeVisible();
  await expect(page.locator(".plugin-overview iframe")).toHaveCount(0);
  await button(page, "@" + author.username).click();
  await expect(pluginsTab(page)).toHaveAttribute("aria-selected", "true");
  await page.getByRole("tab", { name: "Posts" }).click();
  await page.locator(".post-card a.plugin-link").click();
  await expect(page.locator(".plugin-overview")).toContainText("In library v1");
  await page.goBack();
  await expect(page.locator(".post-card")).toBeVisible();
  await button(page, "Like (0)").click();
  await expect(button(page, "Unlike (1)")).toBeVisible();
  writer.once("dialog", dialog => dialog.accept());
  await post.getByRole("button", { name: "Delete" }).click();
  await expect(post).toHaveCount(0);
  const result = await reader("GET", path + "/overview");
  expect(result).toMatchObject({ like_count: 1, is_liked: true, pinned_version_id: added.version_id });
  expect(result.versions).toHaveLength(2);
});

test("the library links to the starter author's profile", async ({ app }) => {
  const page = await app.newPage(await app.createAccount("starter"));
  await showChats(page);
  await openChat(page, "Saved Messages");
  await openEditorLibrary(page);
  await button(page, "Added").click();
  await button(page, "Волна").click({ button: "right" });
  await page.getByRole("link", { name: "Plugin page" }).click();
  await expect(page.locator(".plugin-overview h1")).toHaveText("Волна");
  await page.locator(".release-info .plugin-link").click();
  await expect(page.locator(".profile-plugins .plugin-card")).toHaveCount(23);
});
