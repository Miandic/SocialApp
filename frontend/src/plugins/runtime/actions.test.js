import assert from "node:assert/strict";
import test from "node:test";
import { createGesture, destination, downloadName, frameFiles, transferSize } from "./actions.js";
import { createMedia } from "./plugin-media.js";
import { permissionKey } from "./permissions.js";

test("click proof is scoped to one frame and consumed by the first action", () => {
  const first = createGesture();
  first.grant(createGesture().token);
  assert.equal(first.consume(), false);
  first.grant(first.token);
  assert.equal(first.consume(), true);
  assert.equal(first.consume(), false);
});

test("navigation only accepts HTTP(S) or app hash links, without userinfo", () => {
  const resolve = value => destination(value, "https://app.test");
  assert.equal(resolve("#/users/abc").href, "https://app.test/#/users/abc");
  assert.equal(resolve("http://[::1]:8000/?x=secret#ok").href, "http://[::1]:8000/?x=secret#ok");
  for (const value of ["javascript:alert(1)", "file:///test", "//app.test", "https://user@evil.test",
    "https://", "data:text/html,test", "https://a/" + "a".repeat(8192), {}, null]) {
    assert.equal(resolve(value), null);
  }
  assert.equal(downloadName("a/b\u202egpj.exe"), "a_b_gpj.exe");
});

test("snapshot delivery strips storage metadata and only exposes local resources", async () => {
  const file = new File(["hello"], "note.txt", { type: "text/plain" });
  const entry = {
    ref: "abc", name: file.name, size: file.size, type: file.type,
    file, id: "server-id", key: "secret", iv: "iv", chatId: "private",
  };
  const signal = new AbortController().signal;
  const files = await frameFiles([entry], (value, received) => {
    assert.equal(received, signal);
    return value.file;
  }, signal);
  assert.deepEqual(Object.keys(files[0]).sort(), ["blob", "name", "ref", "size", "type"]);
  assert.equal(files[0].blob instanceof File, false);
  files[0].url = "blob:null/test";
  const { media, openLink } = createMedia({ files, action: async data => data });
  const [info] = media.list();
  assert.deepEqual(info, { ref: "abc", name: file.name, size: file.size, type: file.type });
  assert.equal(media.info("media:abc"), info);
  assert.equal(media.info("server-id"), null);
  assert.equal(await (await media.blob(info)).text(), "hello");
  assert.equal(await media.url("abc"), files[0].url);
  await assert.rejects(media.blob("server-id"));
  await assert.rejects(media.download("missing"));
  assert.equal((await media.download(info)).name, file.name);
  assert.equal((await media.download(file, "copy")).name, "copy");
  assert.equal((await media.pick({ accept: "image/*" })).accept, "image/*");
  assert.equal((await openLink("https://example.test")).action, "open");
  const key = id => permissionKey("post", { media: [{ ref: entry.ref, id }] });
  assert.notEqual(await key("original"), await key("replacement"));
});

test("resource reads reuse bytes within the same encrypted scope, stop on abort and limit concurrency", async () => {
  const first = { ref: "a", id: "shared", type: "text/plain", size: 2, key: "key", iv: "iv" };
  const entries = [first, { ...first, ref: "b" }, { ...first, ref: "c", iv: "other" }];
  assert.equal(transferSize(entries), 2 * (2 + 16));
  assert.equal(transferSize([{ file: new Blob(), size: 2 ** 30 }]), 0);
  assert.equal(transferSize([{ id: "shared", size: 200 }, { id: "shared", size: 200 }]), 200);
  const controller = new AbortController();
  let active = 0, peak = 0, count = 0;
  async function load() {
    count++;
    peak = Math.max(peak, ++active);
    await new Promise(resolve => setTimeout(resolve, 2));
    active--;
    return new Blob(["ok"]);
  }
  const batches = await Promise.all(Array.from({ length: 4 }, () =>
    frameFiles(entries, load, controller.signal)));
  assert.equal(peak, 2);
  assert.equal(count, 8);
  assert.deepEqual(batches[0].map(file => file.ref), ["a", "b", "c"]);
  controller.abort();
  await frameFiles(entries, load, controller.signal);
  assert.equal(count, 8);
});
