import { expect, newAccount, test as base } from "./fixtures.js";

const test = base.extend({
  author: async ({ request }, use) => {
    const account = newAccount("posts");
    const response = await request.post("/api/auth/register", { data: account });
    expect(response.status()).toBe(200);
    const headers = { Authorization: "Bearer " + (await response.json()).access_token };
    await use({
      username: account.username,
      async post(data, status = 200) {
        const result = await request.post("/api/posts", { headers, data });
        expect(result.status()).toBe(status);
        if (result.ok()) return result.json();
      },
      async get(path) {
        const result = await request.get(path, { headers });
        expect(result.status()).toBe(200);
        return result.json();
      },
    });
  },
});

const document = {
  version: 1,
  html: "<b>Привет 🌐</b>",
  css: "b { color: red }",
  js: 'console.log("🌐")',
  preview: "Привет 🌐",
};

test("feed, author list and detail preserve text, legacy media and snapshots", async ({ author }) => {
  const content = "🌐".repeat(5000);
  const media_urls = ["/api/media/old.jpg"];
  const plain = await author.post({ content });
  const legacy = await author.post({ content: "Caption", media_urls });
  const interactive = await author.post({ document, content: "ignored" });
  expect(plain.content).toBe(content);
  expect(plain).not.toHaveProperty("document");
  expect(legacy.media_urls).toEqual(media_urls);
  expect(interactive).toMatchObject({ document, content: document.preview, media_urls: [] });

  const feed = await author.get("/api/posts/feed");
  const profile = await author.get("/api/users/" + author.username + "/posts");
  for (const post of [plain, legacy, interactive]) {
    expect(await author.get("/api/posts/" + post.id)).toEqual(post);
    expect(feed).toContainEqual(post);
    expect(profile).toContainEqual(post);
  }
});

test("invalid post documents fail even when accompanied by valid plain content", async ({ author }) => {
  for (const invalid of [
    "string", [], {}, { ...document, version: 2 }, { ...document, version: "1" },
    { ...document, css: undefined }, { ...document, html: 1 }, { ...document, js: null },
    { ...document, html: " ", js: "" }, { ...document, preview: " " },
    { ...document, preview: "🌐".repeat(181) }, { ...document, plugin_id: "extra" },
    { ...document, html: "\0" },
  ]) {
    await author.post({ content: "valid", document: invalid }, 422);
  }
  await author.post({ content: "x".repeat(5001) }, 422);
  await author.post({}, 422);
  expect(await author.get("/api/posts/feed")).toEqual([]);
});

test("the 64 KiB document limit counts compact JSON in UTF-8", async ({ author }) => {
  const exact = { ...document, preview: "🌐".repeat(180), js: "/* \"🌐\" */\n" };
  exact.js += "x".repeat(65536 - Buffer.byteLength(JSON.stringify(exact)));
  const saved = await author.post({ document: exact });
  expect(saved.document).toEqual(exact);
  await author.post({ document: { ...exact, js: exact.js + "x" } }, 422);
});
