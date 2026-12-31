import { expect, messages, openChat, reloadSignedIn, showChats, test } from "./fixtures.js";

const button = (page, name) => page.getByRole("button", { name, exact: true });

async function saved(page) {
  await showChats(page);
  await openChat(page, "Saved Messages");
}

async function draft(app, js) {
  const page = await app.newPage(await app.createAccount("network"));
  await saved(page);
  await button(page, "Code editor").click();
  await page.getByRole("tab", { name: "JavaScript" }).click();
  await page.locator(".cm-content").focus();
  await page.keyboard.insertText(js);
  return page;
}

const fetchScript = `
  const load = () => plugin.fetch("https://service.test/item?key=private")
    .then(response => response.json())
    .then(data => document.body.textContent = data.value)
    .catch(error => document.body.textContent = error.message);
  document.onclick = load;
  load();
`;

test("a declared destination needs consent before execution, grants persist and can be revoked", async ({ app }) => {
  const page = await draft(app, "// @connect https://service.test\n" + fetchScript);
  const hits = [];
  await page.route("https://service.test/**", route => {
    hits.push(route.request().headers());
    return route.fulfill({ json: { value: "Loaded" }, headers: { "Access-Control-Allow-Origin": "*" } });
  });
  await button(page, "Preview").click();
  await expect(page.locator(".network-prompt")).toContainText("service.test:443");
  await expect(page.locator(".document-preview iframe")).toHaveCount(0);
  await button(page, "Deny access").click();
  await expect(page.frameLocator(".document-preview iframe").locator("body")).toHaveText("Network access denied");
  await button(page, "Send").click();
  const message = messages(page).last();
  const body = message.frameLocator("iframe").locator("body");
  await expect(message.locator(".network-prompt")).toBeVisible();
  await expect(message.locator("iframe")).toHaveCount(0);
  expect(hits).toHaveLength(0);
  await message.getByRole("checkbox").check();
  await button(message, "Allow").click();
  await expect(body).toHaveText("Loaded");
  expect(hits).toHaveLength(1);
  for (const header of ["cookie", "authorization", "referer"]) expect(hits[0][header]).toBeUndefined();
  await reloadSignedIn(page);
  await saved(page);
  await expect(body).toHaveText("Loaded");
  expect(hits).toHaveLength(2);
  await body.click({ button: "right" });
  await button(page, "Network activity").click();
  const activity = page.getByRole("dialog");
  await expect(activity).toContainText("service.test");
  await expect(activity).not.toContainText("private");
  await button(activity, "Revoke access").click();
  await button(activity, "Close").click();
  await body.click();
  await expect(body).toHaveText("Network access denied");
  await expect(message.locator(".network-prompt")).toHaveCount(0);
  await reloadSignedIn(page);
  await saved(page);
  await expect(message.locator(".network-prompt")).toBeVisible();
  expect(hits).toHaveLength(2);
});

test("dynamic ports require separate consent and redirects never follow implicitly", async ({ app }) => {
  const page = await draft(app, `
    plugin.run("sample", async plugin => {
      for (const port of [8011, 8012]) {
        try { await plugin.fetch("http://127.0.0.1:" + port + "/"); }
        catch (error) { document.body.append(error.message + " "); }
      }
    });`);
  const hits = [];
  await page.route(/^http:\/\/127\.0\.0\.1:801[12]\//, route => {
    hits.push(route.request().url());
    return route.fulfill({ status: 302, headers: {
      "Access-Control-Allow-Origin": "*", Location: "http://127.0.0.1:8012/",
    } });
  });
  await button(page, "Send").click();
  const prompt = page.locator(".network-prompt");
  await expect(prompt).toContainText("8011");
  await expect(prompt).toContainText("this device");
  expect(hits).toHaveLength(0);
  await button(prompt, "Allow").click();
  await expect(prompt).toContainText("8012");
  await button(prompt, "Deny access").click();
  const body = messages(page).last().frameLocator("iframe").locator("body");
  await expect(body).toContainText("Network request failed Network access denied");
  expect(hits).toEqual(["http://127.0.0.1:8011/"]);
});

test("a runtime failure does not strand a saved grant", async ({ app }) => {
  const page = await draft(app, "// @connect https://service.test\nthrow Error('failed');");
  await button(page, "Send").click();
  const message = messages(page).last();
  await message.getByRole("checkbox").check();
  await button(message, "Allow").click();
  const error = message.getByRole("alert");
  await expect(error).toContainText("failed");
  await error.click({ button: "right" });
  await button(page, "Network activity").click();
  await button(page, "Revoke access").click();
  await button(page.getByRole("dialog"), "Close").click();
  await button(message, "Restart").click();
  await expect(message.locator(".network-prompt")).toBeVisible();
});

test("an invalid destination leaves a static error without unusable activity controls", async ({ app }) => {
  const page = await draft(app, "// @connect file:///unavailable\ndocument.body.textContent = 'hidden';");
  await button(page, "Send").click();
  const message = messages(page).last();
  const error = message.getByRole("alert");
  await expect(error).toContainText("Invalid @connect declaration");
  await expect(message.locator("iframe")).toHaveCount(0);
  await error.click({ button: "right" });
  await expect(button(page, "Edit a copy")).toBeVisible();
  await expect(button(page, "Network activity")).toHaveCount(0);
});

test("phone activity menu stops a pending transfer without revoking access", async ({ app }) => {
  const page = await draft(app, fetchScript);
  await page.setViewportSize({ width: 360, height: 720 });
  const held = Promise.withResolvers();
  await page.route("https://service.test/**", route => held.resolve(route));
  await button(page, "Send").click();
  const message = messages(page).last();
  const prompt = message.locator(".network-prompt");
  await expect(prompt).toBeVisible();
  expect(await prompt.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
  await button(prompt, "Allow").click();
  const route = await held.promise;
  await message.locator("iframe").click({ button: "right" });
  await button(page, "Network activity").click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.locator("dd")).toHaveText(["1", "1", "0", "0"]);
  await button(dialog, "Stop transfers").click();
  await expect(dialog.locator("dd")).toHaveText(["1", "0", "0", "0"]);
  await expect(dialog.locator("li strong")).toHaveText("Allowed");
  await button(dialog, "Close").click();
  await route.abort();
  await expect(message.frameLocator("iframe").locator("body")).toHaveText("Aborted");
});

test("the app CSP blocks direct resource loading and navigation of the frame", async ({ app }) => {
  const page = await draft(app, `
    const url = "https://blocked.test/";
    fetch(url).catch(() => document.body.textContent = "Blocked");
    const image = new Image();
    image.src = url;
    document.onclick = () => location.assign(url);`);
  const hits = [];
  await page.route("https://blocked.test/**", route => {
    hits.push(route.request().url());
    return route.abort();
  });
  await button(page, "Send").click();
  const body = messages(page).last().frameLocator("iframe").locator("body");
  await expect(body).toHaveText("Blocked");
  const blocked = page.waitForEvent("console", { predicate: msg => msg.text().includes("frame-src") });
  await body.click();
  await blocked;
  expect(hits).toHaveLength(0);
});

test("stopping a JS-only post cancels active and pending fetches and keeps consent on this device", async ({ app }) => {
  const author = await app.createAccount("network_author");
  const account = await app.createAccount("network_reader");
  const writer = await app.newPage(author);
  const token = await writer.evaluate(() => localStorage.getItem("access_token"));
  const js = `// @connect https://service.test
    document.body.textContent = "Started";
    plugin.fetch("https://service.test/item").catch(() => {});
    plugin.fetch("https://waiting.test/item").catch(() => {});`;
  const response = await writer.request.post("/api/posts", {
    headers: { Authorization: "Bearer " + token },
    data: { document: { version: 1, html: "", css: "", js, preview: "Start the demo" } },
  });
  expect(response.status()).toBe(200);
  const page = await app.newPage(account);
  const profile = "/#/users/" + author.username;
  await page.goto(profile);
  // Capture the actual cancellation signal without sending traffic to either host.
  await page.evaluate(() => {
    window.transfers = [];
    const fetch = window.fetch;
    window.fetch = (url, options) => {
      if (!/^https:\/\/(service|waiting)\.test\//.test(url)) return fetch(url, options);
      const { signal } = options;
      window.transfers.push({ url, signal });
      return new Promise((resolve, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      });
    };
  });
  const post = page.locator(".post-card");
  const prompt = post.locator(".network-prompt");
  const run = button(post, "Run");
  await expect(post).toContainText("Start the demo");
  await expect(post.locator("iframe")).toHaveCount(0);
  await expect(prompt).toHaveCount(0);
  await run.click();
  await expect(prompt).toContainText("service.test");
  await prompt.getByRole("checkbox").check();
  await button(prompt, "Allow").click();
  await expect(prompt).toContainText("waiting.test");
  const transfers = () => page.evaluate(() => window.transfers.map(({ url, signal }) => [url, signal.aborted]));
  const url = "https://service.test/item";
  await expect.poll(transfers).toEqual([[url, false]]);
  await post.frameLocator("iframe").locator("body").click({ button: "right" });
  await button(page, "Stop execution").click();
  await expect(prompt).toHaveCount(0);
  await expect(post.locator("iframe")).toHaveCount(0);
  await expect.poll(transfers).toEqual([[url, true]]);
  await run.click();
  await expect(prompt).toContainText("waiting.test");
  await expect.poll(transfers).toEqual([[url, true], [url, false]]);
  await button(prompt, "Deny access").click();
  await expect(prompt).toHaveCount(0);
  const second = await app.newPage(account);
  await second.goto(profile);
  await expect(button(second.locator(".post-card"), "Run")).toBeVisible();
  await button(second, "Trust author").click();
  await expect(button(second, "Revoke trust")).toBeVisible();
  await expect(second.locator(".network-prompt")).toContainText("service.test");
  await expect(second.locator(".post-card iframe")).toHaveCount(0);
});

test("post permissions stay with the snapshot and the context menu reports body bytes", async ({ app }) => {
  const page = await app.newPage(await app.createAccount("postnet"));
  const hits = [];
  await page.route("https://service.test/**", route => {
    hits.push(route.request().postData());
    return route.fulfill({ status: 201, body: "ok", headers: { "Access-Control-Allow-Origin": "*" } });
  });
  await button(page, "Code editor").click();
  await page.getByRole("tab", { name: "JavaScript" }).click();
  await page.locator(".cm-content").focus();
  await page.keyboard.insertText(`
    plugin.run("button", async plugin => {
      // @connect https://service.test
      const response = await plugin.fetch("https://service.test/", { method: "POST", body: "hello" });
      document.body.textContent = response.status + " " + await response.text();
    });
  `);
  await button(page, "Post").click();
  const post = page.locator(".post-card").first();
  await button(post, "Allow").click();
  const body = post.frameLocator("iframe").locator("body");
  await expect(body).toHaveText("201 ok");
  expect(hits).toEqual(["hello"]);
  await body.click({ button: "right" });
  await button(page, "Network activity").click();
  await expect(page.getByRole("dialog").locator("dd")).toHaveText(["1", "0", "5", "2"]);
  await page.keyboard.press("Escape");
  await reloadSignedIn(page);
  await expect(post.locator(".network-prompt")).toBeVisible();
  expect(hits).toHaveLength(1);
});
