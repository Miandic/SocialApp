import assert from "node:assert/strict";
import test from "node:test";
import { createPermissions, declaredOrigins, permissionKey } from "./permissions.js";
import { validate } from "./network/request.js";

const service = "https://example.test";
const sockets = ["wss://example.test", "ws://example.test"];
const signal = new AbortController().signal;
const noop = () => {};

function mockStorage(t) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const items = new Map();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: key => items.get(key),
      setItem: (key, value) => items.set(key, value),
      removeItem: key => items.delete(key),
    },
  });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "localStorage", previous);
    else delete globalThis.localStorage;
  });
  return items;
}

test("prompt for regular declarations first and unisolated sockets separately", () => {
  const declared = [...sockets, service];
  assert.deepEqual(createPermissions(null, declared, noop).beforeRun, declared);
  const access = createPermissions(null, declared, noop, false);
  assert.deepEqual(access.beforeRun, [service]);
  access.decide(access.beforeRun, false, false);
  assert.deepEqual(access.beforeRun, sockets);
  access.decide([sockets[0]], true, false);
  assert.deepEqual(access.beforeRun, [sockets[1]]);
  access.revoke();
  assert.deepEqual(access.beforeRun, []);
});

for (const isolated of [true, false]) {
  test(`remembered socket grants stay separate when switching from isolated=${isolated}`, async t => {
    const items = mockStorage(t);
    const open = mode => createPermissions("key", [service, ...sockets], noop, mode);
    const original = open(isolated);
    original.decide([service], true, true);
    original.decide(sockets, true, true);
    const other = open(!isolated);
    assert.deepEqual(other.beforeRun, sockets);
    assert.deepEqual(other.list(true), [service]);
    assert.equal(other.authorize(service, signal), true);
    const pending = other.authorize(sockets[0], signal);
    assert.equal(other.next(), sockets[0]);
    other.decide(sockets, false, true);
    assert.equal(await pending, false);
    assert.deepEqual(open(!isolated).list(false), sockets);
    assert.deepEqual(open(isolated).list(true), [service, ...sockets]);
    open(!isolated).revoke();
    assert.equal(items.size, 0);
    assert.deepEqual(open(true).beforeRun, [service, ...sockets]);
    assert.deepEqual(open(false).beforeRun, [service]);
  });
}

test("reject malformed, ambiguous and noncanonical saved decisions", t => {
  const items = mockStorage(t);
  const socket = sockets[0];
  for (const entries of [
    [[socket, true, "unisolated"], [service, 1]],
    [[socket, false], [socket, true]],
    [["unisolated:" + service, true], ["unisolated:" + socket + "/path", true]],
    [["unisolated:" + socket, "true"], [socket + ":443", true]],
    [["unisolated:" + socket, false], ["unisolated:" + socket, true]],
  ]) {
    items.set("key", JSON.stringify(entries));
    for (const isolated of [true, false]) {
      const access = createPermissions("key", [socket], noop, isolated);
      assert.deepEqual(access.list(true), []);
      assert.deepEqual(access.beforeRun, [socket]);
    }
  }
});

test("combine actual template declarations without trusting string literals or URL parameters", () => {
  const js = [
    'const note = "// @connect https://other.test";',
    'plugin.run("first", () => {',
    "  // @connect https://EXAMPLE.test:443/path",
    "});",
    "// @connect https://example.test?private=1",
    "// @connect http://[::1]:8020",
  ].join("\n");
  assert.deepEqual(declaredOrigins(js), [service, "http://[::1]:8020"]);
  assert.throws(() => declaredOrigins("// @connect file:///hidden"));
});

test("normalize socket declarations without sharing HTTP grants or accepting socket fetches", () => {
  const origins = declaredOrigins([
    "// @connect https://example.test",
    "// @connect wss://EXAMPLE.test:443/path?token=private",
    "// @connect wss://example.test",
    "// @connect wss://example.test:444",
    "// @connect ws://example.test:80",
  ].join("\n"));
  assert.deepEqual(origins, [service, "wss://example.test", "wss://example.test:444", "ws://example.test"]);
  for (const url of origins.slice(1)) {
    assert.throws(() => validate({ url, method: "GET", headers: [], body: null }));
  }
  for (const url of ["wss://user:secret@example.test", "ws://example.test/#"]) {
    assert.throws(() => declaredOrigins("// @connect " + url));
  }
});

test("a remembered decision is scoped to the owner, document and exact snapshot", async () => {
  const source = { html: "private", css: "", js: "" };
  const key = await permissionKey("post:a:1", source);
  assert.match(key, /^diffract:network:[a-f0-9]{64}$/);
  assert.notEqual(key, await permissionKey("post:b:1", source));
  assert.notEqual(key, await permissionKey("post:a:2", source));
  for (const field of Object.keys(source)) {
    assert.notEqual(key, await permissionKey("post:a:1", { ...source, [field]: "changed" }));
  }
  assert.equal(await permissionKey(null, source), null);
});

test("concurrent consent, cancellation, and revocation are independent of plugin code", async () => {
  const access = createPermissions(null, [], noop);
  const first = access.authorize(service, signal);
  const controller = new AbortController();
  const second = access.authorize(service, controller.signal);
  controller.abort();
  assert.equal(await second, false);
  assert.equal(access.next(), service);
  access.decide([service], true, false);
  assert.equal(await first, true);
  assert.equal(await access.authorize(service, signal), true);
  const pending = access.authorize("https://other.test", signal);
  access.revoke();
  assert.equal(await pending, false);
  assert.equal(await access.authorize(service, signal), false);
  assert.equal(access.next(), undefined);
});
