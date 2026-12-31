const encoder = new TextEncoder();
export const byteLength = text => encoder.encode(text).length;
export const KiB = 1024;
export const sizes = { local: 1024 * KiB, personal: 64 * KiB, shared: 256 * KiB, events: 4 * KiB };

export function requireState(ok, code = "INVALID") {
  if (!ok) throw new StateError(code);
}

export class StateError extends Error {}

const operations = {
  local: ["get", "set", "delete"],
  personal: ["get", "set", "delete", "subscribe"],
  shared: ["get", "set", "delete", "subscribe"],
  events: ["read", "subscribe", "append", "compact"],
  session: ["get", "join", "leave", "subscribe", "configure", "setPermissions", "transferHost", "end"],
};
const name = (s, max) => typeof s === "string" && s.length && !s.includes("\0") && byteLength(s) <= max;
const index = n => Number.isSafeInteger(n) && n >= 0;

function json(value, limit) {
  let text;
  // Bound expansion of repeated references before building the full string.
  // The exact UTF-8 count (including escaping) is checked afterwards.
  let remaining = limit;
  try {
    text = JSON.stringify(value, function (key, item) {
      // Reject implicit conversions such as Date.toJSON().
      requireState(this[key] === item);
      if (item === null || typeof item === "boolean" || Number.isFinite(item)) {
        remaining--;
      } else if (typeof item === "string") {
        remaining -= item.length + 2;
      } else {
        requireState(typeof item === "object" && (Array.isArray(item) || Object.getPrototypeOf(item) === Object.prototype));
        remaining -= 2;
      }
      if (!Array.isArray(this)) remaining -= key.length;
      requireState(remaining >= 0, "QUOTA");
      return item;
    });
  } catch (error) {
    if (error instanceof StateError) throw error;
    throw new StateError("INVALID");
  }
  requireState(byteLength(text) <= limit, "QUOTA");
  return JSON.parse(text);
}

// Construct the wire request from known fields. The document and actor are
// supplied by the shell and authenticated server, never by the plugin.
export function validate(data) {
  const { path, op, key, version } = data;
  requireState(Array.isArray(path) && path.length <= 8 && Array.from(path).every(k => name(k, 64)));
  requireState(typeof op === "string");
  const [area, action] = op.split(".");
  requireState(Object.hasOwn(operations, area) && operations[area].includes(action) && op === area + "." + action);
  const request = { path, op };
  if (area === "events") {
    if (action === "append") {
      requireState(name(data.value?.type, 128));
      request.value = json(data.value, sizes.events);
      const id = data.actionId ?? crypto.randomUUID();
      requireState(typeof id === "string" && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(id));
      request.actionId = id.toLowerCase();
    } else if (action === "compact") {
      requireState(index(data.through));
      request.through = data.through;
      request.value = json(data.value, sizes.shared);
    } else {
      request.after = data.after ?? 0;
      requireState(index(request.after));
    }
  } else if (area === "session") {
    if (action === "configure") request.rules = json(data.rules, 1024);
    if (action === "setPermissions") request.rights = json(data.rights, 128);
    if (action === "setPermissions" || action === "transferHost") {
      requireState(name(data.userId, 64));
      request.userId = data.userId;
    }
  } else {
    requireState(name(key, 128));
    request.key = key;
    if (action === "set") request.value = json(data.value, sizes[area]);
    if (version !== undefined) {
      requireState(index(version));
      request.version = version;
    }
  }
  return request;
}

// Rolling windows are kept across frame remounts. Four busy instances share
// one document budget and the tab can sustain four such documents.
const windows = new Map();
export function charge(documentKey, request) {
  const bucket = request.op === "events.append" ? "append"
    : /\.(set|delete|compact)$/.test(request.op) ? "write" : "other";
  const limit = { append: 20, write: 5, other: 32 }[bucket];
  const now = performance.now();
  for (const [key, timestamps] of windows) {
    while (timestamps[0] <= now - 1000) timestamps.shift();
    if (!timestamps.length) windows.delete(key);
  }
  const doc = documentKey || "preview";
  const keys = [JSON.stringify([doc, request.path]), doc, "tab"].map(key => bucket + ":" + key);
  keys.forEach((key, level) => requireState((windows.get(key)?.length ?? 0) < limit * 4 ** level, "RATE_LIMIT"));
  for (const key of keys) {
    if (!windows.has(key)) windows.set(key, []);
    windows.get(key).push(now);
  }
}
