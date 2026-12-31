import { expect, test } from "./fixtures.js";

async function publish(app, html, js = "", options) {
  const author = await app.createAccount("actions");
  const page = await app.newPage(author, options);
  const token = await page.evaluate(() => localStorage.getItem("access_token"));
  const response = await page.request.post("/api/posts", {
    headers: { Authorization: "Bearer " + token },
    data: { document: { version: 1, html, css: "", js, preview: "Actions" } },
  });
  expect(response.status()).toBe(200);
  await page.goto("/#/users/" + author.username);
  const frame = page.frameLocator(".post-card iframe:not([inert])");
  const dialog = page.locator("dialog.network-panel");
  return { page, frame, dialog };
}

test("container modes are gesture-gated, preserve the frame and restore its reserved space", async ({ app }) => {
  const { page, frame } = await publish(app, "<button>Menu</button><output></output>", `
    const output = document.querySelector("output");
    const add = value => { output.textContent += String(value) + " "; };
    const menu = document.querySelector("button");
    plugin.run("sample", async ({ container }) => {
      container.onModeChange(add);
      container.onResize(({ height }) => output.dataset.height = height);
      add(await container.expand());
      add(await container.resize({ height: 110, width: 280 }));
      add(await container.resize({ height: 210 }));
      menu.onclick = async () => {
        await container.popup({ anchor: menu, placement: "top", height: 260 });
        add(await container.expand());
      };
    });
  `);
  const output = frame.locator("output");
  await expect(output).toHaveText("false true false");
  await expect(output).toHaveAttribute("data-height", "110");
  const slot = page.locator(".post-card .plugin-slot");
  const original = await slot.boundingBox();
  await frame.locator("button").click();
  await expect(output).toHaveText("false true false popup false");
  await expect(output).toHaveAttribute("data-height", "260");
  expect(await slot.boundingBox()).toEqual(original);
  await page.mouse.click(1, 1);
  await expect(output).toHaveText("false true false popup false inline");
  await expect(output).toHaveAttribute("data-height", "110");
  expect(await frame.locator("button").evaluate(() => plugin.container.getBounds())).toEqual({ width: 280, height: 110 });
});

test("a network prompt restores the original frame and keeps priority over expansion", async ({ app }) => {
  const { page, frame } = await publish(app, "<button>Expand</button><output></output>", `
    const output = document.querySelector("output");
    document.querySelector("button").onclick = async () => {
      if (!await plugin.container.expand()) {
        output.textContent = "blocked";
        return;
      }
      try { await plugin.fetch("https://service.test/item"); }
      catch { output.textContent = plugin.container.getMode(); }
    };
  `);
  const button = frame.locator("button");
  await button.click();
  await expect(page.locator(".network-prompt")).toBeVisible();
  await expect(page.locator(".plugin-layer[data-mode]")).toHaveCount(0);
  await button.click();
  await expect(frame.locator("output")).toHaveText("blocked");
  await page.getByRole("button", { name: "Deny access" }).click();
  await expect(frame.locator("output")).toHaveText("inline");
});

test("a synthetic click grants nothing and one real click opens just one prompt", async ({ app }) => {
  const { page, frame, dialog } = await publish(app, "<button>Test</button><output></output>", `
    const show = value => document.querySelector("output").append(String(value) + " ");
    const button = document.querySelector("button");
    button.onclick = () => {
      plugin.openLink("http://127.0.0.1:8000/path?q=test#full").then(show);
      plugin.media.download(new Blob(["hidden"]), "hidden.txt").then(show);
    };
    button.click();
  `);
  const output = frame.locator("output");
  await expect(output).toHaveText("false false");
  await expect(dialog).toHaveCount(0);
  await frame.locator("button").click();
  await expect(dialog).toContainText("http://127.0.0.1:8000/path?q=test#full");
  await expect(dialog).toContainText("this device");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(output).toHaveText("false false false false");
  await expect(page.locator(".network-prompt, dialog.network-panel")).toHaveCount(0);
});

test("a static link works on touch without exposing plugin JS", async ({ app }) => {
  const { page, frame, dialog } = await publish(app,
    '<a href="https://example.test/a?b=c">Visit</a>', "", {
      viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 3,
    });
  await expect(frame.locator("a")).toBeVisible();
  expect(await frame.locator("a").evaluate(() => typeof globalThis.plugin)).toBe("undefined");
  const box = await page.locator(".post-card .plugin-viewport").boundingBox();
  await page.context().route("https://example.test/**", route =>
    route.fulfill({ contentType: "text/html", body: "<body>Example</body>" }));
  await page.touchscreen.tap(box.x + 14, box.y + 16);
  await expect(dialog).toContainText("https://example.test/a?b=c");
  const pending = page.waitForEvent("popup");
  await dialog.getByRole("button", { name: "Open", exact: true }).click();
  const popup = await pending;
  await expect(popup).toHaveURL("https://example.test/a?b=c");
  expect(await popup.evaluate(() => [window.opener, document.referrer])).toEqual([null, ""]);
  await expect(dialog).toHaveCount(0);
});

test("picked files are local to the current run", async ({ app }) => {
  const { page, frame, dialog } = await publish(app, "<button>Pick</button><output></output>", `
    document.querySelector("button").onclick = async () => {
      const file = await plugin.media.pick({ accept: "text/plain" });
      document.querySelector("output").textContent = await file.text() + ":" + plugin.media.list().length;
    };
  `);
  await frame.locator("button").click();
  const chooser = page.waitForEvent("filechooser");
  await dialog.getByRole("button", { name: "Choose file" }).click();
  await (await chooser).setFiles({ name: "picked.txt", mimeType: "text/plain", buffer: Buffer.from("ok") });
  await expect(frame.locator("output")).toHaveText("ok:0");
});

test("generated downloads start only after shell approval", async ({ app }) => {
  const { page, frame, dialog } = await publish(app, "<button>Save</button>", `
    document.querySelector("button").onclick = () => plugin.media.download(new Blob(["test"]), "test.txt");
  `);
  await frame.locator("button").click();
  await expect(dialog).toContainText("test.txt");
  const pending = page.waitForEvent("download");
  await dialog.getByRole("button", { name: "Download" }).click();
  const download = await pending;
  expect(download.suggestedFilename()).toBe("test.txt");
  expect(await download.failure()).toBeNull();
});
