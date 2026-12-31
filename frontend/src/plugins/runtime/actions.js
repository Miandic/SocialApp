// Only the fixed bootstrap can attest to a native click. The iframe's API
// and even the regular channel messages must be treated as user input.
export function createGesture() {
  const token = crypto.getRandomValues(new Uint32Array(4)).join("-");
  let expires = 0;
  return {
    token,
    grant(value) {
      if (value === token) expires = performance.now() + 1000;
    },
    consume() {
      const active = performance.now() < expires;
      expires = 0;
      return active;
    },
  };
}

export function destination(value, origin) {
  if (typeof value !== "string" || value.length > 8192 || !/^(?:https?:\/\/|\/?#\/)/i.test(value)) return null;
  try {
    const url = new URL(value, origin);
    if (url.username || url.password || url.href.length > 8192) return null;
    return url;
  } catch {
    return null;
  }
}

export function downloadName(value) {
  if (typeof value !== "string" || value.length > 255) return null;
  return value.replace(/[\p{Cc}\p{Cf}\\/:*?"<>|]/gu, "_").trim() || "download";
}

// Read sequentially per frame. Share two slots across the tab so a list of
// visible posts cannot start dozens of large decryptions in parallel.
const slots = [Promise.resolve(), Promise.resolve()];
async function read(entry, load, signal) {
  const previous = slots.shift();
  let release;
  slots.push(new Promise(resolve => { release = resolve; }));
  await previous;
  try {
    signal.throwIfAborted();
    return await load(entry, signal);
  } finally {
    release();
  }
}

function resourceKey(entry) {
  return entry.file ?? JSON.stringify([entry.id, entry.chatId, entry.preview, entry.size, entry.key, entry.iv]);
}

export function transferSize(entries) {
  const sizes = new Map();
  for (const entry of entries) {
    if (!entry.file) sizes.set(resourceKey(entry), entry.size + (entry.key ? 16 : 0));
  }
  return Array.from(sizes.values()).reduce((sum, size) => sum + size, 0);
}

// Keep server identifiers, local File timestamps and encryption data in the host.
export async function frameFiles(entries, load, signal) {
  const files = [];
  const cache = new Map();
  for (const entry of entries) {
    if (signal.aborted) break;
    const { ref, name, size, type } = entry;
    const key = resourceKey(entry);
    let blob = null;
    try {
      if (!cache.has(key)) cache.set(key, read(entry, load, signal));
      const bytes = await cache.get(key);
      blob = bytes.slice(0, bytes.size, type);
    } catch {
      // One unavailable resource must not prevent rendering the rest.
    }
    files.push({ ref, name, size, type, blob });
  }
  return files;
}
