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

  await author.locator('header nav [data-page="feed"]').click();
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

  await reader.locator('header nav [data-page="feed"]').click();
  await expect(readerCard).toBeVisible();
  await expect(readerCard.getByRole("button", { name: "Delete" })).toHaveCount(0);
  await readerCard.getByRole("button", { name: /Like \(0\)/ }).click();
  await expect(readerCard.getByRole("button", { name: /Unlike \(1\)/ })).toBeVisible();
  await readerCard.getByRole("button", { name: /View/ }).click();
  await expect(reader.locator("#post-view")).toContainText(text);
  const detailLike = reader.locator('#post-view [data-action="like"]');
  await expect(detailLike).toHaveText("Unlike (1)");
  await detailLike.press("Enter");
  await expect(detailLike).toHaveText("Like (0)");
  await expect(detailLike).toBeFocused();
  await reader.getByRole("button", { name: "← Back" }).press("Enter");
  await expect(readerCard.getByRole("button", { name: "Like (0)" })).toBeVisible();

  await author.route(/\/api\/posts\/feed\?/, (route) => route.fulfill({
    status: 503,
    json: { message: "Feed is temporarily unavailable." },
  }), { times: 1 });
  author.once("dialog", (dialog) => dialog.accept());
  await authorCard.getByRole("button", { name: "Delete" }).click();
  await expect(authorCard).toHaveCount(0);
  await author.getByRole("button", { name: "Retry" }).click();
  await expect(author.locator("#feed-list")).toContainText("No posts yet");
  await reader.locator('header nav [data-page="feed"]').click();
  await expect(reader.locator("#feed-list")).toContainText("No posts yet");
});

test("a feed refresh keeps a newer like and its keyboard focus", async ({ app }) => {
  const page = await app.newPage(await app.createAccount("feed_like"));
  const draft = page.getByRole("textbox", { name: "Write a post" });
  const publish = page.getByRole("button", { name: "Post", exact: true });
  const firstPost = page.locator(".post-card").filter({ hasText: "First post in the feed" });
  await draft.fill("First post in the feed");
  await publish.click();
  await expect(firstPost).toBeVisible();

  const snapshotReady = Promise.withResolvers();
  const releaseSnapshot = Promise.withResolvers();
  await page.route(/\/api\/posts\/feed\?/, async (route) => {
    try {
      const response = await route.fetch();
      expect(response.ok()).toBe(true);
      snapshotReady.resolve();
      await releaseSnapshot.promise;
      await route.fulfill({ response });
    } catch (error) {
      snapshotReady.reject(error);
      throw error;
    }
  }, { times: 1 });

  const like = firstPost.locator('[data-action="like"]');
  try {
    await draft.fill("Trigger a background feed refresh");
    await publish.click();
    await snapshotReady.promise;
    await like.press("Enter");
    await expect(like).toHaveText("Unlike (1)");
  } finally {
    releaseSnapshot.resolve();
  }

  await expect(page.locator(".post-card")).toHaveCount(2);
  await expect(like).toHaveText("Unlike (1)");
  await expect(like).toBeFocused();
});

test("retrying a failed post reuses uploaded attachments", async ({ app }) => {
  const page = await app.newPage(await app.createAccount("post_retry"));
  const draft = page.getByRole("textbox", { name: "Write a post" });
  const publish = page.getByRole("button", { name: "Post", exact: true });
  const image = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4XmMAAQAABQABjTQotAAAAABJRU5ErkJggg==",
    "base64",
  );
  const uploads = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/media/upload") uploads.push(request);
  });
  await page.route("**/api/posts", (route) => route.fulfill({
    status: 503,
    json: { message: "Posting is temporarily unavailable." },
  }), { times: 1 });

  await page.locator("#post-files").setInputFiles({ name: "photo.png", mimeType: "image/png", buffer: image });
  await draft.fill("A photo with a caption");
  await publish.click();
  await expect(page.getByText("Posting is temporarily unavailable.")).toBeVisible();
  await expect(draft).toHaveValue("A photo with a caption");
  await expect(page.getByText("1 file selected.")).toBeVisible();
  await publish.click();
  const post = page.locator(".post-card").filter({ hasText: "A photo with a caption" });
  await expect(post.locator(".media-item")).toBeVisible();
  await expect(draft).toBeEmpty();
  expect(uploads).toHaveLength(1);
});
