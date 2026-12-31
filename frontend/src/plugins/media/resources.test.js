import test from "node:test";
import assert from "node:assert/strict";
import { media } from "../../api.js";
import { createDocument, publishDocument, readDocument } from "../document.js";
import { loadMedia, localMedia, mediaToken, publishAssets, readAssets } from "./resources.js";

test("private files are scoped to a chat and never promoted to public assets", async context => {
  const chatId = crypto.randomUUID();
  const id = crypto.randomUUID();
  const keys = { loadMediaIndex: async () => null, storeMediaIndex: async () => {} };
  const upload = context.mock.method(media, "store", async () => ({ id }));
  const file = new File(["same"], "test.txt");
  const entries = [localMedia(file), localMedia(file)];
  const draft = createDocument({ html: entries.map(mediaToken).join(" "), css: "", js: "", media: entries });
  const doc = await publishDocument(draft, { chatId, keys });
  assert.equal(upload.mock.callCount(), 1);
  const [ciphertext, scope] = upload.mock.calls[0].arguments;
  assert.equal(scope, chatId);
  assert.equal(ciphertext.size, file.size + 16);
  assert.deepEqual(doc.media.map(entry => entry.id), [id, id]);
  assert.equal(doc.media[0].file, undefined);
  assert.equal(doc.media[0].chatId, undefined);
  assert.equal(readDocument(doc), null);
  const copy = readDocument(JSON.stringify(doc), chatId);
  await assert.rejects(publishAssets(copy.media));
  await assert.rejects(publishDocument(copy, { chatId: crypto.randomUUID(), keys }));
  context.mock.method(media, "read", async (requested, chat) => {
    assert.equal(requested, id);
    assert.equal(chat, chatId);
    return ciphertext;
  });
  assert.equal(await (await loadMedia(copy.media[0])).text(), "same");
});

test("remote snapshots cannot request another scope, a local blob or a draft preview", () => {
  const local = localMedia(new File(["text"], "note"));
  const malicious = { ...local, preview: true, id: crypto.randomUUID(), chatId: crypto.randomUUID() };
  const doc = createDocument({ html: mediaToken(local), js: "", css: "", media: [malicious] });
  const [entry] = readDocument(doc).media;
  assert.deepEqual(Object.keys(entry).sort(), ["id", "name", "ref", "size", "type"]);
  assert.deepEqual(readAssets(["media:legacy", "https://example.test"]), []);
  assert.equal(readDocument({ ...doc, media: [malicious, malicious] }), null);
});
