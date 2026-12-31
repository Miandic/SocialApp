import test from "node:test";
import assert from "node:assert/strict";
import { createStateHost } from "./host.js";
import { charge, validate } from "./limits.js";

test("the shell chooses the operation, instance and account scope", () => {
  const request = { op: "shared.set", path: ["a", "child"], key: "key", value: { level: 2 } };
  assert.deepEqual(validate({ ...request, userId: "fake", authorId: "fake", postId: "elsewhere" }), request);
  for (const patch of [
    { path: [""] }, { path: Array(9).fill("a") }, { path: ["🙂".repeat(17)] },
    { key: "" }, { op: "session.heartbeat" }, { op: "local.get.set" }, { version: -1 },
    { op: "events.append", value: { type: "a" }, actionId: "bad" },
  ]) assert.throws(() => validate({ ...request, ...patch }), /INVALID/);
});

test("non-JSON values cannot be silently saved as null or empty objects", () => {
  const write = value => validate({ op: "personal.set", path: [], key: "data", value });
  const cycle = {};
  cycle.next = cycle;
  for (const value of [undefined, NaN, Infinity, new Map(), new Date(), new Uint8Array(2), cycle]) {
    assert.throws(() => write({ value }), /INVALID/);
  }
  const row = { text: "abc".repeat(1024) };
  assert.throws(() => write(Array(32).fill(row)), /QUOTA/);
  assert.deepEqual(write([row, row, null, false, 1]).value, [row, row, null, false, 1]);
});

test("quotas span repeated frames, nested instances and the tab and expire together", t => {
  let now = 100000;
  t.mock.method(performance, "now", () => now);
  const write = (doc, path) => charge(doc, { op: "shared.set", path: [path] });
  for (let doc = 0; doc < 4; doc++) {
    for (let path = 0; path < 4; path++) {
      for (let n = 0; n < 5; n++) write("post" + doc, String(path));
      assert.throws(() => write("post" + doc, String(path)), /RATE_LIMIT/);
    }
    assert.throws(() => write("post" + doc, "other"), /RATE_LIMIT/);
  }
  assert.throws(() => write("other", "other"), /RATE_LIMIT/);
  now += 1000;
  write("post0", "0");
});

test("regular session reads cannot defer lease renewal, and abort clears both timers", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const calls = [];
  const replies = [];
  const controller = new AbortController();
  t.after(() => controller.abort());
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem() {} } });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, "localStorage", original);
    else delete globalThis.localStorage;
  });
  t.mock.method(globalThis, "fetch", async (url, options) => {
    calls.push(JSON.parse(options.body).op);
    return Response.json({ hostId: "me", rules: { onDisconnect: "transfer" }, ended: false });
  });
  const host = createStateHost("post:me:example", null, controller.signal, msg => replies.push(msg));
  await host.handle({ op: "session.subscribe", path: [], id: 1 });
  for (let n = 0; n < 11; n++) {
    await new Promise(resolve => setImmediate(resolve));
    t.mock.timers.tick(1000);
  }
  assert.ok(calls.filter(op => op === "session.get").length >= 5);
  assert.equal(calls.filter(op => op === "session.heartbeat").length, 1);
  assert.equal(replies.length, 1);
  assert.equal(replies[0].result.userId, "me");
  controller.abort();
  const stopped = calls.length;
  t.mock.timers.tick(60000);
  assert.equal(calls.length, stopped);
});
