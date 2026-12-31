import { byteLength, requireState, sizes } from "./limits.js";

export function change(entries, request, area, maxGrowth = Infinity) {
  const { key, op, version, value } = request;
  const previous = entries.get(key);
  const current = previous?.version ?? 0;
  if (op.endsWith(".get")) return { version: current, value: previous?.value ?? null };
  requireState(version === undefined || version === current, "CONFLICT");
  const remove = op.endsWith(".delete");
  if (!previous && remove) return { version: 0 };
  const next = { version: current + 1, value: remove ? null : value };
  requireState(previous || entries.size < 128, "QUOTA");
  const size = remove ? 0 : byteLength(JSON.stringify(next.value));
  const total = [...entries.values()].reduce((sum, item) => sum + item.size, 0);
  const growth = size - (previous?.size ?? 0);
  requireState(total + growth <= sizes[area] && growth <= maxGrowth, "QUOTA");
  entries.set(key, { ...next, size });
  return { version: next.version };
}

let database;
function open() {
  database ??= new Promise((resolve, reject) => {
    const req = indexedDB.open("diffract-plugin-state", 1);
    req.onupgradeneeded = () => req.result.createObjectStore("local");
    req.onsuccess = () => {
      req.result.onversionchange = () => {
        req.result.close();
        database = null;
      };
      resolve(req.result);
    };
    req.onerror = () => {
      database = null;
      reject(req.error);
    };
  });
  return database;
}

// A read/write transaction serializes changes across tabs. The small index
// and per-path records commit together, without reading unrelated payloads.
export async function localStorageRequest(documentKey, request, signal) {
  const db = await open();
  signal.throwIfAborted();
  const write = request.op !== "local.get";
  const path = JSON.stringify(request.path);
  const record = [documentKey, path];
  return new Promise((resolve, reject) => {
    const tx = db.transaction("local", write ? "readwrite" : "readonly");
    const store = tx.objectStore("local");
    const load = store.get(record);
    const index = write && store.get(documentKey);
    let result;
    let error;
    tx.onabort = () => reject(error || tx.error);
    tx.oncomplete = () => resolve(result);
    (index || load).onsuccess = () => {
      try {
        signal.throwIfAborted();
        const entries = load.result || new Map();
        result = change(entries, request, "local");
        if (!write) return;
        const usage = index.result || new Map();
        usage.set(path, [...entries.values()].reduce((n, item) => n + item.size, 0));
        requireState(usage.size <= 64 && [...usage.values()].reduce((n, size) => n + size, 0) <= 4 * sizes.local, "QUOTA");
        store.put(entries, record);
        store.put(usage, documentKey);
      } catch (reason) {
        error = reason;
        tx.abort();
      }
    };
  });
}
