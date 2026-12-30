import assert from "node:assert/strict";
import test from "node:test";
import { addressSpace, createNetwork, normalizeOrigin } from "./index.js";
import { activate, reserve } from "./limits.js";

const request = {
  type: "fetch", id: 1, method: "GET", headers: [], body: null,
  url: "https://api.example.org/path?secret=hidden",
};

function fixture(t, authorize = () => true, fetch = () => new Response("ok")) {
  const replies = [];
  const onChange = t.mock.fn();
  const session = createNetwork({ key: t.name, authorize, onChange });
  t.after(() => session.close());
  const mock = t.mock.method(globalThis, "fetch", fetch);
  const run = (changes = {}) => session.handle({ ...request, ...changes }, result => replies.push(result));
  return { session, replies, run, mock, onChange };
}

test("normalize origins and classify IP literals without guessing DNS answers", () => {
  assert.equal(normalizeOrigin("https://EXAMPLE.org:443/path?p=1"), "https://example.org");
  assert.equal(normalizeOrigin("http://127.1:8080/a"), "http://127.0.0.1:8080");
  assert.equal(normalizeOrigin("http://example.org:80/a"), "http://example.org");
  for (const url of ["https://user:pass@example.org", "data:,x", "/relative"])
    assert.throws(() => normalizeOrigin(url));
  for (const host of ["127.1", "localhost.", "app.localhost", "[::1]", "::ffff:127.0.0.1"])
    assert.equal(addressSpace(host), "loopback", host);
  for (const host of ["10.0.0.1", "172.31.1.1", "192.168.1.1", "box.local", "fe80::1", "[fd00::1]", "[::ffff:c0a8:101]"])
    assert.equal(addressSpace(host), "local", host);
  assert.equal(addressSpace("example.org"), "unknown");
  assert.equal(addressSpace("8.8.8.8"), "public");
  assert.equal(addressSpace("[2606:4700:4700::1111]"), "public");
});

test("reject malformed messages before asking permission and fail closed on denial", async t => {
  const authorize = t.mock.fn(() => false);
  const { run, replies, mock } = fixture(t, authorize);
  for (const invalid of [
    { method: "TRACE" }, { headers: [["Cookie", "bad"]] }, { headers: [["bad"]] },
    { body: "bad" }, { method: "POST", body: new ArrayBuffer(1024 ** 2 + 1) },
    { url: "file:///private" }, { headers: [["x-test", "x".repeat(16384)]] },
  ]) await run(invalid);
  assert.equal(authorize.mock.callCount(), 0);
  await run();
  assert.equal(authorize.mock.callCount(), 1);
  assert.equal(mock.mock.callCount(), 0);
  assert.ok(replies.every(item => item.error));
});

test("use host policy and restrict statistics to origins and byte counts", async t => {
  const authorize = t.mock.fn(() => true);
  const { run, session, mock, replies } = fixture(t, authorize);
  await run({ method: "POST", body: new ArrayBuffer(3), credentials: "include", redirect: "follow" });
  const [, options] = mock.mock.calls[0].arguments;
  assert.equal(authorize.mock.calls[0].arguments[0], "https://api.example.org");
  assert.equal(options.credentials, "omit");
  assert.equal(options.redirect, "error");
  assert.equal(options.referrerPolicy, "no-referrer");
  assert.equal(options.targetAddressSpace, "public");
  assert.equal(replies[0].status, 200);
  assert.equal(new TextDecoder().decode(replies[0].body), "ok");
  assert.deepEqual(session.snapshot(), {
    requests: 1, sockets: 0, activeSockets: 0, sent: 3, received: 2, active: 0, origins: ["https://api.example.org"],
  });
  await run({ url: "http://[::1]:8000" });
  assert.equal(mock.mock.calls[1].arguments[1].targetAddressSpace, "loopback");
});

test("stop pending permission and suppress late replies on close", async t => {
  const { run, session, replies, mock } = fixture(t, (_, signal) =>
    new Promise(resolve => signal.addEventListener("abort", () => resolve(true))));
  const first = run();
  session.stop();
  await first;
  assert.equal(replies[0].error, "Aborted");
  const next = run();
  session.close();
  await next;
  assert.equal(replies.length, 1);
  assert.equal(mock.mock.callCount(), 0);
});

test("cancel oversized stream regardless of declared size", async t => {
  const cancel = t.mock.fn();
  const { run, replies } = fixture(t, undefined, () => new Response(new ReadableStream({
    pull(controller) { controller.enqueue(new Uint8Array(1024 ** 2)); }, cancel,
  }), { headers: { "content-length": "1" } }));
  await run();
  assert.equal(cancel.mock.callCount(), 1);
  assert.equal(replies[0].error, "Traffic limit exceeded");
});

test("abort by id and enforce timeout through response reading", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { run, replies } = fixture(t, undefined, (_, { signal }) => new Response(new ReadableStream({
    start(controller) { signal.addEventListener("abort", () => controller.error(signal.reason)); },
  })));
  const first = run();
  await new Promise(resolve => setImmediate(resolve));
  await run({ type: "abort" });
  await first;
  assert.equal(replies[0].error, "Aborted");
  const second = run();
  await new Promise(resolve => setImmediate(resolve));
  t.mock.timers.tick(15000);
  await second;
  assert.equal(replies[1].error, "Timeout");
});

test("pending prompts are bounded per session and leave transfer capacity free", async t => {
  const { run, replies } = fixture(t);
  const sessions = Array.from({ length: 4 }, (_, key) => createNetwork({
    key, onChange() {},
    authorize: (_, signal) => new Promise(resolve => signal.addEventListener("abort", () => resolve(false))),
  }));
  const waits = [];
  for (const session of sessions) {
    for (let id = 0; id < 4; id++) waits.push(session.handle({ ...request, id }, () => {}));
    assert.equal(session.snapshot().active, 0);
    await session.handle({ ...request, id: 4 }, result => assert.equal(result.error, "Request limit exceeded"));
  }
  await run();
  assert.equal(replies[0].status, 200);
  for (const session of sessions) session.close();
  await Promise.all(waits);
});

test("batch streaming updates while reporting active transfers", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let stream;
  const { run, session, onChange } = fixture(t, undefined, () => new Response(new ReadableStream({
    start(controller) { stream = controller; },
  })));
  const task = run();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(session.snapshot().active, 1);
  for (let i = 0; i < 10; i++) stream.enqueue(new Uint8Array(2));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(onChange.mock.callCount(), 1);
  t.mock.timers.tick(200);
  assert.equal(onChange.mock.callCount(), 2);
  assert.equal(session.snapshot().received, 20);
  stream.close();
  await task;
  assert.equal(session.snapshot().active, 0);
  assert.equal(onChange.mock.callCount(), 3);
});

test("concurrency, rate and byte limits persist across frames and expire", t => {
  let now = 100000;
  t.mock.method(performance, "now", () => now);
  const slots = Array.from({ length: 16 }, (_, i) => activate(Math.floor(i / 4)));
  assert.equal(activate(5), null);
  slots[4].release();
  assert.equal(activate(0), null);
  for (const i of [0, 5, 8, 12]) {
    assert.ok(slots[i].charge(16 * 1024 ** 2));
    assert.equal(slots[i].charge(1), false);
  }
  const extra = activate(5);
  assert.equal(extra.charge(1), false);
  extra.release();
  slots.forEach((slot, i) => { if (i !== 4) slot.release(); });
  now += 61000;
  for (let i = 0; i < 120; i++) {
    if (i === 30) assert.equal(reserve(0), false);
    const key = Math.floor(i / 30);
    assert.ok(reserve(key));
    const slot = activate(key);
    assert.ok(slot.charge(1));
    slot.release();
  }
  assert.equal(reserve(6), false);
});
