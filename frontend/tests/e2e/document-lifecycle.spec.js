import { expect, test } from "@playwright/test";
import { runInNewContext } from "node:vm";
import { guardLoops } from "../../src/plugins/runtime/guardLoops.js";

test("instrumentation preserves strict mode, labels, bindings and line numbers", () => {
  const js = `"use strict"
    const __checkLoop = 2, performance = null;
    let n = 0;
    outer: for (let i = 0; i < 4; i++)
      for (const x of [1, 2]) if (x === 2) continue outer; else n += x;
    do n--; while (n > 2);
    for (const key in {x: 1}) n++;
    while (n < 5) { n += __checkLoop; }
    this.result = [n, (function () { return this; })()];`;
  const guarded = guardLoops(js, "Timeout");
  expect(guarded.split("\n")).toHaveLength(js.split("\n").length);
  const context = { performance, setTimeout };
  runInNewContext(guarded, context, { timeout: 1000 });
  expect(context.result).toEqual([5, undefined]);
  expect(() => guardLoops("for (", "Timeout")).toThrow();
});

test("the visible feed shares eight slots and a waiting preview can run immediately", async ({ page }) => {
  await page.goto("/tests/e2e/document-lifecycle.html");
  await page.evaluate(() => window.renderFeed(200));
  const frames = page.locator("iframe");
  const rows = page.locator("article");
  await expect(frames).toHaveCount(8);
  const waiting = rows.nth(9);
  await waiting.getByRole("button", { name: "Run" }).click();
  await expect(waiting.locator("iframe")).toHaveCount(1);
  await expect(frames).toHaveCount(8);
  const retained = await waiting.locator("iframe").elementHandle();
  await page.evaluate(() => window.renderFeed(200));
  await page.evaluate(() => window.scrollTo(0, 145));
  await expect(rows.nth(8).locator("iframe")).toHaveCount(1);
  expect(await retained.evaluate(element => element.isConnected)).toBe(true);
  await rows.last().scrollIntoViewIfNeeded();
  await expect(waiting.locator("iframe")).toHaveCount(0);
  await expect(frames).toHaveCount(8);
  await page.evaluate(() => window.renderFeed(0));
  await expect(frames).toHaveCount(0);
});

test("a synchronous loop leaves a static preview and a responsive host", async ({ page }) => {
  await page.goto("/tests/e2e/document-lifecycle.html");
  await page.evaluate(() => window.renderFeed(1, "while (true);"));
  const error = page.getByRole("alert");
  await expect(error).toContainText("Script time limit exceeded");
  await expect(page.locator("article")).toContainText("Static 0");
  await expect(page.locator("iframe")).toHaveCount(0);
  await page.getByRole("button", { name: "Restart" }).click();
  await expect(error).toContainText("Script time limit exceeded");
  await page.evaluate(() => window.renderFeed(1, "document.body.textContent = 'Recovered'"));
  await expect(page.frameLocator("iframe").locator("body")).toHaveText("Recovered");
});
