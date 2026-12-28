import { expect, reloadSignedIn, test } from "./fixtures.js";

const button = (root, name) => root.getByRole("button", { name, exact: true });
const post = (page) => page.locator(".post-card");
const input = (page) => page.getByRole("textbox", { name: "Write a post" });

async function setSource(page, tab, text) {
  await page.getByRole("tab", { name: tab, exact: true }).click();
  await page.locator(".cm-content").press("ControlOrMeta+a");
  await page.keyboard.insertText(text);
}

test("the author can combine plugins and publish a self-contained snapshot, readers only get static previews", async ({ app }) => {
  const owner = await app.createAccount("post_doc");
  const writer = await app.newPage(owner, { viewport: { width: 1440, height: 900 } });
  const reader = await app.newPage(await app.createAccount("post_reader"));
  await reader.goto("/#/users/" + owner.username);
  await button(reader, "Follow").click();
  await expect(button(reader, "Unfollow")).toBeVisible();

  await input(writer).fill("Try again");
  await input(writer).press("ControlOrMeta+a");
  await button(writer, "Code editor").click();
  for (const name of ["Волна", "Счётчик"]) {
    await button(writer, "Plugins").click();
    await button(writer, "Added").click();
    await button(writer.locator(".plugin-grid"), name).click();
    await button(writer, "Apply").click();
  }
  await expect(post(writer)).toHaveCount(0);
  await button(writer, "Preview").click();
  const preview = writer.frameLocator('iframe[title="Preview"]');
  await expect(preview.locator("body")).toContainText("Try again");
  await preview.locator("button").click();
  await expect(preview.locator("b")).toHaveText("1");
  const publish = writer.waitForRequest("**/api/posts");
  await button(writer, "Post").click();
  const payload = (await publish).postDataJSON();
  expect(Object.keys(payload)).toEqual(["document"]);
  expect(payload.document).toMatchObject({ version: 1, preview: expect.stringContaining("Try again") });
  expect(payload.document.js).toContain("plugin.run");
  const frame = post(writer).frameLocator("iframe");
  await expect(frame.locator("b")).toHaveText("0");
  await expect(input(writer)).toBeEmpty();
  await reloadSignedIn(writer);
  await expect(post(writer).locator("iframe")).toHaveCount(1);
  await frame.locator("button").click();
  await expect(frame.locator("b")).toHaveText("1");
  await post(writer).getByRole("button", { name: /View post/ }).click();
  await expect(frame.locator("b")).toHaveText("0");
  await writer.locator('header [data-page="profile"]').click();
  await expect(frame.locator("b")).toHaveText("0");

  async function expectStaticPreview() {
    await expect(post(reader).locator(".post-content")).toHaveText(payload.document.preview);
    await expect(post(reader).locator("iframe")).toHaveCount(0);
  }
  await reader.reload();
  await expectStaticPreview();
  await reader.locator('header nav [data-page="feed"]').click();
  await expectStaticPreview();
  await button(post(reader), "Like (0)").click();
  await expect(button(post(reader), "Unlike (1)")).toBeVisible();
  await post(reader).getByRole("button", { name: /View post/ }).click();
  await expectStaticPreview();
});

test("source edits survive a failed publish and a runtime failure can be restarted", async ({ app }) => {
  const page = await app.newPage(await app.createAccount("post_js"));
  await button(page, "Code editor").click();
  await setSource(page, "HTML", "<button>Click</button>");
  await setSource(page, "JavaScript", "const broken = ;");
  await expect(page.locator(".source-error")).toBeVisible();
  await expect(button(page, "Post")).toBeDisabled();
  // Let the browser finish the click before the error unmounts the iframe.
  const script = 'document.querySelector("button").onclick = () => requestAnimationFrame(() => { throw Error("Click failed") })';
  await setSource(page, "JavaScript", script);
  await page.route("**/api/posts", (route) => route.fulfill({
    status: 503,
    json: { message: "Retry publication" },
  }), { times: 1 });
  await button(page, "Post").click();
  await expect(page.getByText("Retry publication")).toBeVisible();
  await expect(page.locator(".cm-content")).toHaveText(script);
  await button(page, "Post").click();
  const run = post(page).frameLocator("iframe").locator("button");
  await run.click();
  await expect(post(page).getByRole("alert")).toContainText("Click failed");
  await expect(post(page).locator("iframe")).toHaveCount(0);
  await button(post(page), "Restart").click();
  await expect(run).toBeVisible();
  await expect(page.locator("#post-view")).toHaveCount(0);
});

for (const mobile of [false, true]) {
  test(`${mobile ? "phone" : "desktop"} quick post applies the default plugin automatically and keeps Unicode boundaries`, async ({ app }) => {
    const options = mobile ? { viewport: { width: 360, height: 760 }, isMobile: true, hasTouch: true } : {};
    const page = await app.newPage(await app.createAccount("post_quick"), options);
    const text = "a".repeat(179) + "🌐!";
    await input(page).fill(text);
    await expect(page.locator('#post-form input[type="checkbox"]')).toHaveCount(0);
    const request = page.waitForRequest("**/api/posts");
    await button(page, "Post").click();
    expect((await request).postDataJSON().document.preview).toBe(text.slice(0, -1));
    await expect(post(page).frameLocator("iframe").locator("body")).toHaveText(text);
  });
}
