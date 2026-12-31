import { auth, media } from "../../api.js";
import { t } from "../../shared/i18n.js";
import { privateUploads, unseal } from "./private.js";

export const MAX_FILES = 64;
export const MAX_FILE_SIZE = 200 * 1024 * 1024;
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
export const isId = value => typeof value === "string" && uuid.test(value);

export const mediaToken = entry => "media:" + entry.ref;

function check(condition) {
  if (!condition) throw new Error(t("Invalid media resource"));
}

function metadata({ ref, name, type, size }) {
  check(isId(ref) && typeof name === "string" && name.trim() && !name.includes("\0") && Array.from(name).length <= 255);
  check(typeof type === "string" && /^[\x20-\x7e]{1,127}$/.test(type));
  check(Number.isSafeInteger(size) && size >= 0 && size <= MAX_FILE_SIZE);
  return { ref, name, type, size };
}

export function localMedia(file) {
  const { name, size, type } = file;
  const entry = metadata({ ref: crypto.randomUUID(), name, size, type: type || "application/octet-stream" });
  return { ...entry, file };
}

// Accept only wire fields. In particular a document cannot opt into the
// author's private draft endpoint or choose another conversation's scope.
function stored(entry, chatId) {
  check(entry && isId(entry.id));
  const result = { ...metadata(entry), id: entry.id };
  if (entry.key != null || entry.iv != null) {
    check(isId(chatId) && typeof entry.key === "string" && typeof entry.iv === "string");
    check(/^[A-Za-z0-9+/]{43}=$/.test(entry.key) && /^[A-Za-z0-9+/]{16}$/.test(entry.iv));
    return { ...result, key: entry.key, iv: entry.iv, chatId };
  }
  return chatId ? { ...result, chatId } : result;
}

export function readAssets(resources = [], preview = false) {
  const assets = [];
  for (const value of resources) {
    if (!value.startsWith("media:")) continue;
    try {
      const asset = stored(JSON.parse(value.slice(6)));
      assets.push(preview ? { ...asset, preview: true } : asset);
    } catch {
      // Older versions accepted free-form URLs, including arbitrary schemes.
    }
  }
  return assets;
}

export function readMedia(entries, chatId) {
  check(Array.isArray(entries) && entries.length <= MAX_FILES);
  const items = entries.map(entry => stored(entry, chatId));
  check(new Set(items.map(item => item.ref)).size === items.length);
  return items;
}

// Keep unreferenced entries in editor history for undo, but never upload
// them or expose them to the running document.
export function referencedMedia({ html, css, js, media = [] }) {
  const used = new Map();
  for (const entry of media) {
    const token = mediaToken(entry);
    if ([html, css, js].some(text => text?.includes(token))) used.set(entry.ref, entry);
  }
  if (used.size > MAX_FILES) throw new Error(t("At most 64 files are allowed"));
  return [...used.values()];
}

export async function loadMedia(entry, signal) {
  signal?.throwIfAborted();
  if (entry.file instanceof Blob) return entry.file;
  const expected = entry.size + (entry.key ? 16 : 0);
  const blob = await media.read(entry.id, entry.chatId, signal, entry.preview, expected);
  check(blob.size === expected);
  const data = entry.key ? await unseal(blob, entry) : blob;
  signal?.throwIfAborted();
  return new Blob([data], { type: entry.type });
}

// A draft contains either a local File or a previously bound immutable ID.
// Never copy a chat key into a plugin release or into a public post.
async function upload(entries, context, signal = context?.signal) {
  check(entries.length <= MAX_FILES);
  const session = auth.sessionSignal();
  const storedEntries = [];
  let encrypt;
  for (const entry of entries) {
    session.throwIfAborted();
    signal?.throwIfAborted();
    if (entry.file) {
      let binding;
      if (context) {
        encrypt ??= await privateUploads(context);
        binding = await encrypt(entry.file);
      } else {
        const bytes = entry.file.slice(0, entry.size, "application/octet-stream");
        binding = await media.store(bytes, null, signal ? AbortSignal.any([session, signal]) : session);
      }
      storedEntries.push(stored({ ...metadata(entry), ...binding }, context?.chatId));
    } else {
      check(!entry.key || entry.chatId === context?.chatId);
      storedEntries.push(stored(entry, context?.chatId));
    }
  }
  return storedEntries.map(({ chatId, ...entry }) => entry);
}

export async function publishAssets(entries, signal) {
  const uploaded = await upload(entries, null, signal);
  return uploaded.map(entry => "media:" + JSON.stringify(entry));
}

export async function publishMedia(document, context) {
  if (!document.media?.length) return document;
  return { ...document, media: await upload(document.media, context) };
}
