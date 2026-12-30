import assert from "node:assert/strict";
import test from "node:test";
import { createPermissions, declaredOrigins, permissionKey } from "./permissions.js";

const service = "https://example.test";
const signal = new AbortController().signal;
const noop = () => {};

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
