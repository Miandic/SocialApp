import { createDirectChat, expect, test } from "./fixtures.js";

test("profile edits, following, feed visibility and post actions work across accounts", async ({ app }) => {
  const [owner, follower] = await Promise.all([app.createAccount("author"), app.createAccount("follower")]);
  const [author, reader] = await Promise.all([app.newPage(owner), app.newPage(follower)]);
  const text = "A post for my followers";

  await author.locator('header [data-page="profile"]').click();
  await author.getByRole("button", { name: "Edit profile" }).click();
  await author.locator('#edit-form [name="display_name"]').fill("Updated display name");
  await author.locator('#edit-form [name="bio"]').fill("Updated profile bio");
  await author.getByRole("button", { name: "Save", exact: true }).click();
  await expect(author.getByRole("heading", { name: "Updated display name" })).toBeVisible();
  await expect(author.locator(".profile-card")).toContainText("Updated profile bio");

  await author.locator('header a[data-page="feed"]').click();
  await author.getByPlaceholder("What's on your mind?").fill(text);
  await author.getByRole("button", { name: "Post", exact: true }).click();
  const authorCard = author.locator(".post-card").filter({ hasText: text });
  const readerCard = reader.locator(".post-card").filter({ hasText: text });
  await expect(authorCard).toBeVisible();
  await expect(readerCard).toHaveCount(0);

  await createDirectChat(reader, { ...owner, username: owner.username, displayName: "Updated display name" });
  await reader.locator("#chat-header .chat-header-link").click();
  await expect(reader.getByRole("heading", { name: "Updated display name" })).toBeVisible();
  await reader.getByRole("button", { name: "Follow", exact: true }).click();
  await expect(reader.getByRole("button", { name: "Unfollow", exact: true })).toBeVisible();
  await expect(reader.locator("#followers-link")).toHaveText("1 followers");

  await reader.locator('header a[data-page="feed"]').click();
  await expect(readerCard).toBeVisible();
  await expect(readerCard.getByRole("button", { name: "Delete" })).toHaveCount(0);
  await readerCard.getByRole("button", { name: /Like \(0\)/ }).click();
  await expect(readerCard.getByRole("button", { name: /Unlike \(1\)/ })).toBeVisible();
  await readerCard.getByRole("button", { name: /Unlike \(1\)/ }).click();
  await expect(readerCard.getByRole("button", { name: /Like \(0\)/ })).toBeVisible();
  await readerCard.getByRole("button", { name: /View/ }).click();
  await expect(reader.locator("#post-view")).toContainText(text);

  author.once("dialog", (dialog) => dialog.accept());
  await authorCard.getByRole("button", { name: "Delete" }).click();
  await expect(authorCard).toHaveCount(0);
  await reader.locator('header a[data-page="feed"]').click();
  await expect(reader.locator("#feed-list")).toContainText("No posts yet");
});
