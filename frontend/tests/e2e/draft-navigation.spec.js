import { composer, createDirectChat, expect, openChat, openEditorLibrary, showChats, test } from "./fixtures.js";

const saved = "Saved Messages";
const button = (page, name) => page.getByRole("button", { name, exact: true });
const feed = (page) => page.locator('header nav [data-page="feed"]').click();

test("text and code drafts belong to their conversation or post", async ({ app }) => {
  const page = await app.newPage(await app.createAccount("drafts"));
  const peer = await app.createAccount("draftpeer");
  const post = page.locator("#post-content");
  const code = page.locator(".cm-content");
  await post.fill("Post in progress");
  await feed(page);
  await expect(post).toHaveText("Post in progress");
  await createDirectChat(page, peer);
  await composer(page).fill("Direct draft");
  await openChat(page, peer.username);
  await expect(composer(page)).toHaveText("Direct draft");
  await openChat(page, saved);
  await expect(composer(page)).toBeEmpty();
  await composer(page).fill("Private note");
  await composer(page).press("ControlOrMeta+a");
  await openChat(page, peer.username);
  await expect(composer(page)).toHaveText("Direct draft");
  await openChat(page, saved);
  await expect(composer(page)).toHaveText("Private note");
  await button(page, "Code editor").click();
  await expect(code).toBeFocused();
  await page.keyboard.insertText("Edited note");
  await expect(code).toHaveText("Edited note");
  await page.getByRole("tab", { name: "CSS", exact: true }).click();
  await code.press("ControlOrMeta+a");
  await page.keyboard.insertText("b { color: red }");
  await feed(page);
  await expect(post).toHaveText("Post in progress");
  await button(page, "Code editor").click();
  await expect(code).toHaveText("Post in progress");
  await code.press("ControlOrMeta+a");
  await page.keyboard.insertText("Edited post");
  await showChats(page);
  await openChat(page, saved);
  await expect(code).toHaveText("b { color: red }");
  await page.getByRole("tab", { name: "HTML", exact: true }).click();
  await expect(code).toHaveText("Edited note");
  await openChat(page, peer.username);
  await expect(composer(page)).toHaveText("Direct draft");
  await feed(page);
  await expect(code).toHaveText("Edited post");
});

test("returning to the chat list preserves text on a phone", async ({ app }) => {
  const page = await app.newPage(await app.createAccount("draftphone"), {
    viewport: { width: 390, height: 844 },
  });
  await showChats(page);
  await openChat(page, saved);
  await composer(page).fill("Private note");
  await button(page, "Back to chats").click();
  await openChat(page, saved);
  await expect(composer(page)).toHaveText("Private note");
});

test("sticker changes survive cancelled navigation and browser back", async ({ app }) => {
  const page = await app.newPage(await app.createAccount("guard"));
  await showChats(page);
  await openChat(page, saved);
  await openEditorLibrary(page);
  await button(page, "Create sticker").click();
  const name = page.getByLabel("Title", { exact: true });
  await name.fill("Unsaved sticker");
  page.once("dialog", (dialog) => dialog.dismiss());
  await feed(page);
  await expect(name).toHaveValue("Unsaved sticker");
  page.once("dialog", (dialog) => dialog.dismiss());
  await page.goBack();
  await expect(name).toHaveValue("Unsaved sticker");
  page.once("dialog", (dialog) => dialog.accept());
  await page.goBack();
  await expect(name).toHaveCount(0);
  await expect(button(page, "Create sticker")).toBeVisible();
});
