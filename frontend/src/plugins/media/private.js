import { media } from "../../api.js";

const encode = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes)));
const decode = text => Uint8Array.from(atob(text), character => character.charCodeAt(0));

// The key and IV travel inside the encrypted document. The storage API only
// receives ciphertext and never sees the digest of the original file.
async function seal(bytes, chatId, signal) {
  const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, true, ["encrypt"]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, bytes);
  const { id } = await media.store(new Blob([encrypted], { type: "application/octet-stream" }), chatId, signal);
  return { id, key: encode(await crypto.subtle.exportKey("raw", key)), iv: encode(iv) };
}

export async function unseal(blob, entry) {
  const key = await crypto.subtle.importKey("raw", decode(entry.key), "AES-GCM", false, ["decrypt"]);
  return crypto.subtle.decrypt({ name: "AES-GCM", iv: decode(entry.iv) }, key, await blob.arrayBuffer());
}

// Reuse a complete immutable ciphertext, never a key/IV pair for new data.
// The bounded index belongs to the sender's account and this chat only.
export async function privateUploads({ chatId, keys, signal }) {
  const recent = new Map(await keys.loadMediaIndex(chatId).catch(() => null));
  const pending = new Map();
  return async file => {
    const bytes = await file.arrayBuffer();
    const digest = encode(await crypto.subtle.digest("SHA-256", bytes));
    if (pending.has(digest)) return pending.get(digest);
    let sealed = recent.get(digest);
    if (sealed) {
      try {
        await media.reuse(sealed.id, chatId, signal);
      } catch (error) {
        if (error.status !== 404) throw error;
        sealed = null;
      }
    }
    sealed ??= await seal(bytes, chatId, signal);
    pending.set(digest, sealed);
    recent.delete(digest);
    recent.set(digest, sealed);
    signal?.throwIfAborted();
    // Storage quota or private browsing must not prevent sending.
    await keys.storeMediaIndex(chatId, [...recent].slice(-128)).catch(() => {});
    return sealed;
  };
}
