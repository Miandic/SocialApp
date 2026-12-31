import { randomUUID } from "node:crypto";
import { test as base, expect } from "@playwright/test";

export { expect };

export async function openEditorLibrary(page, { touch = false, restored = false } = {}) {
  const activate = (control) => touch ? control.tap() : control.click();
  const toggle = page.getByRole("button", { name: "Plugins", exact: true });
  const panel = page.locator(".plugin-library");
  await activate(page.getByRole("button", { name: "Code editor", exact: true }));
  if (!restored) {
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(panel).toBeHidden();
    await activate(toggle);
  }
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(panel).toBeVisible();
}

export function newAccount(label) {
  const username = `e2e_${label}_${randomUUID().slice(0, 8)}`;
  return {
    username,
    email: `${username}@example.test`,
    password: "Diffract-e2e-2026",
  };
}

export const test = base.extend({
  app: async ({ request, browser, baseURL, locale, viewport }, use) => {
    const additionalContexts = [];

    async function createAccount(label) {
      const account = newAccount(label);
      const response = await request.post("/api/auth/register", { data: account });
      expect(response.status(), "the test backend registers the account").toBe(200);
      return { ...account, id: (await response.json()).user.id };
    }

    async function newPage(account, options) {
      const isolated = await browser.newContext({
        baseURL,
        locale,
        viewport,
        ...options,
      });
      additionalContexts.push(isolated);
      const page = await isolated.newPage();
      await page.goto("/");
      if (account) await login(page, account);
      return page;
    }

    try {
      await use({ createAccount, newPage });
    } finally {
      await Promise.all(additionalContexts.map((profile) => profile.close()));
    }
  },
});

export function socketConnected(page) {
  return page.waitForEvent("console", {
    predicate: (message) => message.type() === "log" && message.text() === "[WS] Connected",
    timeout: 10_000,
  });
}

export async function fillLogin(page, loginName, password) {
  const form = page.locator("#login-form");
  await form.locator('[name="login"]').fill(loginName);
  await form.locator('[name="password"]').fill(password);
}

export async function login(page, account, loginName = account.username) {
  await fillLogin(page, loginName, account.password);
  await Promise.all([
    socketConnected(page),
    page.getByRole("button", { name: "Login", exact: true }).click(),
  ]);
  await expect(page.locator("#logout-btn")).toBeVisible();
}

export async function logout(page) {
  await page.locator("#logout-btn").click();
  await expect(page.getByRole("heading", { name: "Login" })).toBeVisible();
  await expect(page.locator('header [data-page="chats"]')).toHaveCount(0);
}

export async function pluginApi(request, account) {
  const response = await request.post("/api/auth/login", {
    data: { login: account.username, password: account.password },
  });
  expect(response.status()).toBe(200);
  const headers = { Authorization: "Bearer " + (await response.json()).access_token };
  return async (method, path = "", data, status = method === "GET" || method === "POST" ? 200 : 204) => {
    const res = await request.fetch("/api/plugins" + path, { method, headers, data });
    expect(res.status(), method + " " + path + " " + (res.ok() ? "" : await res.text())).toBe(status);
    if (status === 200) return res.json();
  };
}

export async function showChats(page) {
  await page.locator('header [data-page="chats"]').click();
  await expect(page.locator("#chat-list")).toBeVisible();
  await expect(page.locator("#chat-list")).not.toHaveText("Loading chats…");
}

export function chatItem(page, name) {
  return page.locator(".chat-item").filter({
    has: page.getByText(name, { exact: true }),
  });
}

export function composer(page) {
  return page.locator("#chat-input");
}

export function messages(page) {
  return page.locator("#chat-messages .message");
}

export function message(page, text) {
  return messages(page).filter({ has: page.getByText(text, { exact: true }) });
}

export async function expectChat(page, name) {
  await expect(page.locator("#chat-header strong")).toHaveText(name);
  await expect(composer(page)).toHaveAttribute("contenteditable", "true");
  await expect(page.locator("#chat-messages")).not.toHaveText("Loading messages...");
  await expect(page.locator("#chat-messages .error-msg")).toHaveCount(0);
}

export async function openChat(page, name) {
  await chatItem(page, name).click();
  await expectChat(page, name);
}

export async function createDirectChat(page, peer) {
  await showChats(page);
  await page.getByRole("button", { name: "+ New", exact: true }).click();
  await page.getByPlaceholder("Enter username to chat with").fill(peer.username);
  await page.getByRole("button", { name: "Start", exact: true }).click();
  await expectChat(page, peer.displayName ?? peer.username);
}

export async function sendText(page, text) {
  await composer(page).fill(text);
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(message(page, text)).toHaveCount(1);
}

export async function reloadSignedIn(page) {
  await Promise.all([socketConnected(page), page.reload()]);
  await expect(page.locator("#logout-btn")).toBeVisible();
}
