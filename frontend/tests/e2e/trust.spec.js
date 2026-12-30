import { chatItem, createDirectChat, expect, expectChat, messages, test } from "./fixtures.js";

const button = (root, name) => root.getByRole("button", { name, exact: true });
const html = "<button>Ready</button>";
const js = `const b = document.querySelector("button");
b.textContent = "Running";
b.onclick = () => b.textContent = "Changed";`;
const output = (root) => root.frameLocator("iframe").locator("button");

async function preview(root) {
  await expect(button(root, "Run")).toBeVisible();
  await expect(output(root)).toHaveText("Ready");
  await expect(root.locator("iframe")).toHaveAttribute("inert", "");
  await expect(root.locator("iframe")).toHaveCSS("pointer-events", "none");
}

async function settings(page) {
  await page.locator('header [data-page="profile"]').click();
  await page.locator(".profile-settings summary").click();
  await expect(page.locator("#trust-messages")).toHaveValue("trusted");
  await expect(page.locator("#trust-posts")).toHaveValue("trusted");
}

async function setMode(page, kind, value) {
  const select = page.locator("#trust-" + kind);
  await select.selectOption(value);
  await expect(select).toHaveValue(value);
  await expect(select).toBeEnabled();
}

async function sendDocument(page) {
  await button(page, "Code editor").click();
  for (const [tab, text] of [["HTML", html], ["JavaScript", js]]) {
    await page.getByRole("tab", { name: tab, exact: true }).click();
    await page.locator(".cm-content").press("ControlOrMeta+a");
    await page.keyboard.insertText(text);
  }
  await button(page, "Send").click();
  await expect(output(messages(page))).toHaveText("Running");
}

async function secondDevice(app, account, first) {
  const second = await app.newPage(account);
  if (process.env.E2E_ENCRYPTED_WEB_CHAT === "true") {
    await first.locator("#approve-device-btn").click();
    await expect(second.locator("#device-pending-status")).toBeHidden();
    await second.locator("#dismiss-sync-banner").click();
  }
  return second;
}

for (const mobile of [false, true]) {
  const layout = mobile ? "phone" : "desktop";
  const options = mobile ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } : {};

  test(`${layout}: a direct document can be run, stopped and copied independently of account trust`, async ({ app }) => {
    const [alice, bob] = await Promise.all([app.createAccount("sender"), app.createAccount("reader")]);
    const [writer, reader] = await Promise.all([app.newPage(alice), app.newPage(bob, options)]);
    const second = await secondDevice(app, bob, reader);
    await createDirectChat(writer, bob);
    await writer.locator(".trust-dismiss").click();
    await expect(writer.locator(".trust-banner")).toHaveCount(0);
    await sendDocument(writer);
    await reader.locator('header [data-page="notifications"]').click();
    const notice = reader.locator('#notif-list [data-type="message"]');
    await expect(notice).toContainText("Ready");
    await expect(notice).not.toContainText("querySelector");
    await expect(reader.locator("iframe")).toHaveCount(0);
    await notice.click();
    await expectChat(reader, alice.username);
    const item = chatItem(reader, alice.username);
    await expect(item.locator(".chat-preview")).toContainText("Ready");
    if (process.env.E2E_ENCRYPTED_WEB_CHAT === "true") {
      const id = await item.getAttribute("data-chat-id");
      const token = await reader.evaluate(() => localStorage.getItem("access_token"));
      const headers = { Authorization: "Bearer " + token };
      const history = await reader.request.get(`/api/messenger/chats/${id}/messages`, { headers });
      expect(await history.json()).toMatchObject([{ message_type: "interactive", encrypted_content: "e2ee" }]);
      const notices = await reader.request.get("/api/notifications", { headers });
      expect(notices.status()).toBe(200);
      expect(await notices.text()).not.toMatch(/Ready|querySelector/);
    }
    const doc = messages(reader);
    await expect(reader.locator(".trust-banner")).toHaveCount(1);
    await expect(button(reader, "Block (coming soon)")).toBeDisabled();
    await preview(doc);
    if (mobile) await button(doc, "Run").tap();
    else await button(doc, "Run").click();
    await expect(output(doc)).toHaveText("Running");
    await output(doc).click();
    await expect(output(doc)).toHaveText("Changed");
    await output(doc).click({ button: "right" });
    await button(reader, "Stop execution").click();
    await preview(doc);

    await second.goto("/#/users/" + alice.username);
    await expect(button(second, "Trust author")).toBeEnabled();
    await button(second, "Follow").click();
    await expect(button(second, "Unfollow")).toBeVisible();
    await expect(button(second, "Trust author")).toBeEnabled();
    await button(reader, "Trust").click();
    await expect(button(second, "Revoke trust")).toBeEnabled();
    await expect(reader.locator(".trust-banner")).toHaveCount(0);
    await expect(button(second, "Unfollow")).toBeVisible();
    // Explicit stop wins even when a new grant would normally start the document.
    await preview(doc);
    await button(doc, "Run").click();
    await expect(output(doc)).toHaveText("Running");
    await button(second, "Revoke trust").click();
    await expect(button(reader, "Trust")).toBeEnabled();
    await preview(doc);
    await expect(button(second, "Unfollow")).toBeVisible();
    await button(second, "Trust author").click();
    await expect(output(doc)).toHaveText("Running");
    await settings(second);
    await setMode(second, "messages", "none");
    await preview(doc);
    await setMode(second, "messages", "all");
    await expect(output(doc)).toHaveText("Running");
    await expect(second.locator("#trust-posts")).toHaveValue("trusted");
    await setMode(second, "messages", "none");
    await preview(doc);
    await doc.locator(".message-meta").click({ button: "right" });
    await button(reader, "Source code").click();
    const dialog = reader.getByRole("dialog");
    await expect(dialog.locator("pre")).toContainText(html);
    await reader.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await doc.locator(".message-meta").click({ button: "right" });
    await button(reader, "Edit a copy").click();
    await expect(reader.locator(".cm-content")).toContainText("Ready");
  });

  test(`${layout}: post trust follows the author across profile, feed and detail`, async ({ app }) => {
    const [alice, bob] = await Promise.all([app.createAccount("author"), app.createAccount("viewer")]);
    const [writer, reader] = await Promise.all([app.newPage(alice), app.newPage(bob, options)]);
    const token = await writer.evaluate(() => localStorage.getItem("access_token"));
    const response = await writer.request.post("/api/posts", {
      headers: { Authorization: "Bearer " + token },
      data: { document: { version: 1, html, css: "", js, preview: "Ready" } },
    });
    expect(response.status()).toBe(200);
    const second = await secondDevice(app, bob, reader);
    await settings(second);
    await reader.goto("/#/users/" + alice.username);
    const post = reader.locator(".post-card");
    await preview(post);
    await button(reader, "Follow").click();
    await expect(button(reader, "Unfollow")).toBeVisible();
    await preview(post);
    await setMode(second, "posts", "all");
    await expect(output(post)).toHaveText("Running");
    await setMode(second, "posts", "trusted");
    await preview(post);
    await button(reader, "Trust author").click();
    await expect(output(post)).toHaveText("Running");
    await button(reader, "Unfollow").click();
    await expect(button(reader, "Follow")).toBeVisible();
    await expect(button(reader, "Revoke trust")).toBeEnabled();
    await button(reader, "Follow").click();
    await expect(button(reader, "Unfollow")).toBeVisible();
    await button(reader, "Feed").click();
    await expect(output(post)).toHaveText("Running");
    await post.getByRole("button", { name: /View post/ }).click();
    await expect(post.locator('[data-action="open"]')).toHaveCount(0);
    await expect(output(post)).toHaveText("Running");
    await setMode(second, "posts", "none");
    await preview(post);
    await expect(second.locator("#trust-messages")).toHaveValue("trusted");
    await button(post, "Run").click();
    await expect(output(post)).toHaveText("Running");
    await output(post).click({ button: "right" });
    await button(reader, "Stop execution").click();
    await preview(post);
    await button(post, "Run").click({ button: "right" });
    await button(reader, "Edit a copy").click();
    await expect(reader.locator(".cm-content")).toContainText("Ready");
    await expect(reader.locator('iframe:not([inert]), .network-prompt')).toHaveCount(0);
  });
}
