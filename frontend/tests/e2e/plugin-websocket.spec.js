import { once } from "node:events";
import { createServer } from "node:http";
import { wsServer as WebSocketServer } from "playwright-core/lib/utilsBundle";
import { expect, test as base } from "./fixtures.js";

const button = (root, name) => root.getByRole("button", { name, exact: true });

// Use the ws implementation bundled with the pinned Playwright version. Count upgrades
// before accepting them so a failed handshake can't look like a prevented connection.
const test = base.extend({
  echo: async ({}, use) => {
    const upgrades = [];
    const sockets = new WebSocketServer({ noServer: true });
    const server = createServer((request, response) => {
      response.setHeader("Access-Control-Allow-Origin", "*");
      response.end("loaded");
    });
    server.on("upgrade", (request, socket, head) => {
      upgrades.push(request);
      sockets.handleUpgrade(request, socket, head, client => {
        client.on("message", (bytes, binary) => client.send(bytes, { binary }));
      });
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const host = "127.0.0.1:" + server.address().port;
    try {
      await use({ origin: "ws://" + host, http: "http://" + host, upgrades, clients: sockets.clients });
    } finally {
      for (const client of sockets.clients) client.terminate();
      sockets.close();
      await new Promise(resolve => server.close(resolve));
    }
  },
});

async function reloadWithoutIsolation(page) {
  if (!await page.evaluate(() => "credentialless" in HTMLIFrameElement.prototype)) return;
  await page.addInitScript(() => { delete HTMLIFrameElement.prototype.credentialless; });
  await page.reload();
}

async function publish(app, js, { disableIsolation = false } = {}) {
  const author = await app.createAccount("socket");
  const page = await app.newPage(author);
  const token = await page.evaluate(() => localStorage.getItem("access_token"));
  const response = await page.request.post("/api/posts", {
    headers: { Authorization: "Bearer " + token },
    data: { document: { version: 1, html: "Socket <output></output>", css: "", js, preview: "Socket" } },
  });
  expect(response.status()).toBe(200);
  await page.context().addCookies([{
    url: "http://127.0.0.1/", name: "diffract_session", value: "private", httpOnly: true,
  }]);
  if (disableIsolation) await reloadWithoutIsolation(page);
  await page.goto("/#/users/" + author.username);
  const post = page.locator(".post-card");
  const output = post.frameLocator("iframe:not([inert])").locator("output");
  return { page, post, output, prompt: post.locator(".network-prompt") };
}

function connect(origin) {
  return `
    const output = document.querySelector("output");
    const socket = plugin.websocket("${origin}/echo?token=redacted");
    socket.onopen = () => output.append("open ");
    socket.onerror = () => output.append("error ");
    socket.onclose = () => output.append("close ");
    socket.onmessage = () => output.append("message ");
  `;
}

test("declared socket exchanges text and bytes across expansion without credentials", async ({ app, echo }) => {
  const { page, post, prompt, output } = await publish(app, `// @connect ${echo.origin}
    plugin.run("sample", plugin => {
      ${connect(echo.origin)}
      socket.onopen = () => {
        socket.send("hi🪐");
        socket.send(new Uint8Array([99, 0, 255, 99]).subarray(1, 3));
      };
      socket.onmessage = ({ data }) => {
        output.append(data instanceof ArrayBuffer ? new Uint8Array(data).join(",") : data, " ");
      };
      output.onclick = async () => {
        if (await plugin.container.expand()) {
          socket.send("expanded");
          output.onclick = () => socket.close();
        }
      };
    });
  `);
  await expect(prompt).toContainText(echo.origin);
  await expect(prompt).toContainText("this device");
  await expect(post.locator("iframe")).toHaveCount(0);
  expect(echo.upgrades).toHaveLength(0);
  await button(prompt, "Allow").click();
  await expect(output).toHaveText("hi🪐 0,255");
  await expect(page.locator("body > iframe[credentialless]")).toHaveAttribute("allow", "loopback-network *");
  await expect(post.locator("iframe")).not.toHaveAttribute("allow", /network/);
  const [request] = echo.upgrades;
  expect(request.url).toBe("/echo?token=redacted");
  expect(request.headers.origin).toBe("null");
  for (const header of ["cookie", "authorization", "referer"]) expect(request.headers[header]).toBeUndefined();
  await output.click();
  await expect(post.locator('[data-mode="expanded"]')).toBeVisible();
  await expect(output).toHaveText("hi🪐 0,255 expanded");
  await page.keyboard.press("Escape");
  await expect(post.locator('[data-mode="expanded"]')).toHaveCount(0);
  await output.click({ button: "right" });
  await button(page, "Network activity").click();
  const activity = page.locator("dialog.network-activity");
  await expect(activity).toContainText(echo.origin);
  await expect(activity).not.toContainText("redacted");
  await expect(activity.locator("dd")).toHaveText(["0", "1", "1", "1", "16", "16"]);
  await button(activity, "Close").click();
  await output.click();
  await expect(output).toContainText("close");
  await expect(page.locator("body > iframe[credentialless]")).toHaveCount(0);
  await expect.poll(() => echo.clients.size).toBe(0);
  expect(echo.upgrades).toHaveLength(1);
});

test("HTTP consent does not allow WebSocket and the plugin cannot bypass denial", async ({ app, echo }) => {
  const { prompt, output } = await publish(app, `// @connect ${echo.http}
    plugin.fetch("${echo.http}/").then(response => response.text()).then(text => {
      ${connect(echo.origin)}
      output.append(text, " ");
      new WebSocket("${echo.origin}/direct").onerror = () => output.append("blocked ");
    });
  `);
  await expect(prompt).toContainText(echo.http);
  await button(prompt, "Allow").click();
  await expect(prompt).toContainText(echo.origin);
  await expect(prompt).not.toContainText("redacted");
  await expect(output).toContainText("loaded blocked");
  expect(echo.upgrades).toHaveLength(0);
  await button(prompt, "Deny access").click();
  await expect(output).toHaveText("loaded blocked error close");
  expect(echo.upgrades).toHaveLength(0);
});

for (const action of ["Stop transfers", "Revoke access", "Stop execution", "Unload"]) {
  test(`dynamic socket closes on ${action}`, async ({ app, echo }) => {
    const { page, post, prompt, output } = await publish(app, connect(echo.origin));
    await expect(prompt).toContainText(echo.origin);
    expect(echo.upgrades).toHaveLength(0);
    await button(prompt, "Allow").click();
    await expect(output).toHaveText("open");
    if (action === "Unload") {
      await page.locator('header [data-page="chats"]').click();
      await expect(post).toHaveCount(0);
    } else {
      await output.click({ button: "right" });
      if (action === "Stop execution") {
        await button(page, action).click();
        await expect(button(post, "Run")).toBeVisible();
        const preview = post.frameLocator("iframe[inert]").locator("output");
        await expect(preview).toBeAttached();
        expect(await preview.evaluate(() => typeof globalThis.plugin)).toBe("undefined");
      } else {
        await button(page, "Network activity").click();
        const activity = page.locator("dialog.network-activity");
        await button(activity, action).click();
        await expect(activity.locator("li strong")).toHaveText(action === "Stop transfers" ? "Allowed" : "No permission");
        await expect(output).toContainText("close");
      }
    }
    await expect.poll(() => echo.clients.size).toBe(0);
    expect(echo.upgrades).toHaveLength(1);
  });
}

test("oversized messages cannot pass in either direction", async ({ app, echo }) => {
  const { prompt, output } = await publish(app, connect(echo.origin) + `
    socket.onopen = () => {
      try { socket.send(new ArrayBuffer(256 * 1024 + 1)); }
      catch (error) { output.append(error.name, " "); }
    };
  `);
  await button(prompt, "Allow").click();
  await expect(output).toHaveText("RangeError");
  const [client] = echo.clients;
  client.send(Buffer.alloc(256 * 1024 + 1));
  await expect(output).toHaveText("RangeError error close");
  await expect.poll(() => echo.clients.size).toBe(0);
  expect(echo.upgrades).toHaveLength(1);
});

async function expectIsolationWarning(prompt, echo, upgrades = 0) {
  await expect(prompt).toContainText(echo.origin);
  await expect(prompt).toContainText("cookies");
  await expect(button(prompt, "Allow")).toHaveCount(0);
  await expect(button(prompt, "Allow without isolation")).toBeVisible();
  expect(echo.upgrades).toHaveLength(upgrades);
}

test("denying a dynamic socket without isolation prevents the handshake", async ({ app, echo }) => {
  const { prompt, output } = await publish(app, connect(echo.origin), { disableIsolation: true });
  await expectIsolationWarning(prompt, echo);
  await button(prompt, "Deny access").click();
  await expect(output).toHaveText("error close");
  expect(echo.upgrades).toHaveLength(0);
});

test("explicit unisolated consent uses the sandbox and can be remembered and revoked", async ({ app, echo }) => {
  const { page, post, prompt, output } = await publish(app, `
    ${connect(echo.origin)}
    socket.onopen = () => socket.send("ping");
    socket.onmessage = ({ data }) => output.append(data, " ");
  `, { disableIsolation: true });
  await expectIsolationWarning(prompt, echo);
  await prompt.getByRole("checkbox").check();
  await button(prompt, "Allow without isolation").click();
  await expect(output).toHaveText("ping");
  const transport = page.locator("body > iframe:not([credentialless])");
  await expect(transport).toHaveAttribute("sandbox", "allow-scripts");
  await expect(transport).toHaveAttribute("allow", "loopback-network *");
  await expect(post.locator("iframe")).not.toHaveAttribute("allow", /network/);
  expect(echo.upgrades[0].headers.origin).toBe("null");
  await page.reload();
  await expect(output).toHaveText("ping");
  await expect(prompt).toHaveCount(0);
  expect(echo.upgrades).toHaveLength(2);
  await output.click({ button: "right" });
  await button(page, "Network activity").click();
  await expect(page.locator("dialog.network-activity")).toContainText("WebSocket without cookie isolation");
  await button(page.locator("dialog.network-activity"), "Revoke access").click();
  await expect(output).toContainText("close");
  await expect.poll(() => echo.clients.size).toBe(0);
  await page.reload();
  await expectIsolationWarning(prompt, echo, 2);
});

test("failed isolation never retries using browser credentials", async ({ app, echo }) => {
  const { page, prompt, output } = await publish(app, connect(echo.origin));
  await expect(button(prompt, "Allow")).toBeVisible();
  // Simulate a browser that reports support but fails to isolate the new frame.
  await page.evaluate(() => {
    Object.defineProperty(HTMLIFrameElement.prototype, "credentialless", { set() {} });
  });
  await button(prompt, "Allow").click();
  await expect(output).toHaveText("error close");
  await expect(prompt).toHaveCount(0);
  expect(echo.upgrades).toHaveLength(0);
});

test("a saved isolated grant cannot start an unisolated socket after reload", async ({ app, echo }) => {
  const { page, post, prompt, output } = await publish(app, `// @connect ${echo.origin}
    ${connect(echo.origin)}
  `);
  await prompt.getByRole("checkbox").check();
  await button(prompt, "Allow").click();
  await expect(output).toHaveText("open");
  await page.reload();
  await expect(output).toHaveText("open");
  expect(echo.upgrades).toHaveLength(2);
  await reloadWithoutIsolation(page);
  await expectIsolationWarning(prompt, echo, 2);
  await expect(post.locator("iframe")).toHaveCount(0);
  await button(prompt, "Deny access").click();
  await expect(output).toHaveText("error close");
  expect(echo.upgrades).toHaveLength(2);
});

test("mixed declarations allow HTTP even when unisolated socket consent is denied", async ({ app, echo }) => {
  const { post, prompt, output } = await publish(app, `// @connect ${echo.origin}
    // @connect ${echo.http}
    ${connect(echo.origin)}
    plugin.fetch("${echo.http}/").then(response => response.text()).then(text => output.append(text, " "));
  `, { disableIsolation: true });
  await expect(prompt).toContainText(echo.http);
  await expect(prompt).not.toContainText(echo.origin);
  await expect(post.locator("iframe")).toHaveCount(0);
  await button(prompt, "Allow").click();
  await expectIsolationWarning(prompt, echo);
  await expect(prompt).not.toContainText(echo.http);
  await expect(post.locator("iframe")).toHaveCount(0);
  await button(prompt, "Deny access").click();
  await expect(output).toContainText("loaded");
  await expect(output).toContainText("error close");
  expect(echo.upgrades).toHaveLength(0);
});

test("closing while waiting for permission cancels the prompt", async ({ app, echo }) => {
  const { output, prompt } = await publish(app, connect(echo.origin) + `
    output.append("Cancel ");
    output.onclick = () => socket.close();
  `);
  await expect(prompt).toContainText(echo.origin);
  await output.click();
  await expect(prompt).toHaveCount(0);
  await expect(output).toContainText("close");
  expect(echo.upgrades).toHaveLength(0);
});
