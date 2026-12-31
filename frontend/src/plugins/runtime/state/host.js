import { devices, pluginState } from "../../../api.js";
import { charge, requireState, StateError, validate } from "./limits.js";
import { localStorageRequest } from "./storage.js";
import { privateState } from "./private.js";
import { previewState } from "./preview.js";

function codeFor(error) {
  if (error instanceof StateError) return error.message;
  if (error.name === "QuotaExceededError" || error.apiCode === "quota_exceeded") return "QUOTA";
  if (error.status === 429) return "RATE_LIMIT";
  return ({ 400: "INVALID", 401: "FORBIDDEN", 403: "FORBIDDEN", 404: "NOT_FOUND",
    409: "CONFLICT", 413: "QUOTA", 422: "INVALID" })[error.status] || "UNAVAILABLE";
}

function page({ events, snapshot, hasMore, droppedThrough = 0 }) {
  return {
    events: events.map(({ seq, userId, value }) => ({ seq, userId, type: value.type, data: value.data })),
    snapshot: snapshot && { through: snapshot.through, value: snapshot.value },
    hasMore, droppedThrough,
  };
}

function backend(documentKey, context, signal) {
  if (!documentKey) return previewState();
  const [kind, userId, id] = documentKey.split(":");
  const send = request => pluginState(kind, id, request, signal);
  const secure = kind === "message" && !context?.device?.plain;
  const encrypted = secure && context?.device && privateState(context, id, userId, devices.getUserBundles);

  return async request => {
    signal.throwIfAborted();
    if (request.op.startsWith("local.")) return localStorageRequest(documentKey, request, signal);
    const session = request.op.startsWith("session.");
    if (secure) requireState(encrypted && context.device.verified, "KEY_UNAVAILABLE");
    if (secure && !session) return encrypted(request, send);
    const result = await send(request);
    if (session) result.userId = userId;
    return result;
  };
}

export function createStateHost(documentKey, context, signal, send) {
  const execute = backend(documentKey, context, signal);
  const subscriptions = new Map();
  const heartbeats = new Map();
  let active = 0;

  signal.addEventListener("abort", () => {
    for (const item of subscriptions.values()) clearTimeout(item.timer);
    for (const timer of heartbeats.values()) clearTimeout(timer);
    subscriptions.clear();
    heartbeats.clear();
  }, { once: true });

  // Only hosts with a disconnect policy need a lease. An inactive frame
  // stops renewing it even if the script never explicitly left the game.
  function presence(path, session) {
    if (!documentKey || signal.aborted) return;
    const key = JSON.stringify(path);
    if (session.ended || session.hostId !== session.userId || session.rules.onDisconnect === "wait") {
      clearTimeout(heartbeats.get(key));
      heartbeats.delete(key);
      return;
    }
    if (heartbeats.has(key)) return;
    const refresh = async () => {
      const current = heartbeats.get(key);
      const request = { op: "session.heartbeat", path };
      try {
        charge(documentKey, request);
        const renewed = await execute(request);
        if (current !== heartbeats.get(key)) return;
        heartbeats.delete(key);
        presence(path, renewed);
      } catch (error) {
        if (current !== heartbeats.get(key)) return;
        if (!signal.aborted && ["UNAVAILABLE", "RATE_LIMIT"].includes(codeFor(error))) heartbeats.set(key, setTimeout(refresh, 5000));
        else heartbeats.delete(key);
      }
    };
    heartbeats.set(key, setTimeout(refresh, 10000));
  }

  async function run(request) {
    const result = await execute(request);
    if (request.op.startsWith("session.")) presence(request.path, result);
    if (request.op === "events.read") return page(result);
    return result;
  }

  function cancel(id) {
    clearTimeout(subscriptions.get(id)?.timer);
    subscriptions.delete(id);
  }

  // Read after the last delivered version/sequence. No live stream can race
  // the initial read, and a slow request can't accumulate pending polls.
  function watch(id, request) {
    requireState(!subscriptions.has(id) && subscriptions.size < 12, "QUOTA");
    const area = request.op.split(".")[0];
    const query = { ...request, op: area + (area === "events" ? ".read" : ".get") };
    const item = {};
    subscriptions.set(id, item);
    const current = () => !signal.aborted && subscriptions.get(id) === item;
    async function poll() {
      if (!current()) return;
      let delay = 1200;
      try {
        charge(documentKey, query);
        const result = await run(query);
        if (!current()) return;
        let changed;
        if (area === "events") {
          const cursor = Math.max(query.after, result.events.at(-1)?.seq ?? 0,
            result.snapshot?.through ?? 0, result.droppedThrough);
          changed = cursor !== query.after;
          query.after = cursor;
          if (result.hasMore && changed) delay = 100;
        } else if (area === "session") {
          const revision = JSON.stringify(result);
          changed = revision !== item.revision;
          item.revision = revision;
        } else {
          changed = !result.unchanged && result.version !== query.ifVersion;
          if (changed) query.ifVersion = result.version;
        }
        if (changed) send({ type: "stateUpdate", id, result: area === "personal" ? result.value : result });
      } catch (error) {
        if (!current()) return;
        const code = codeFor(error);
        if (code !== "UNAVAILABLE" && code !== "RATE_LIMIT") {
          cancel(id);
          send({ type: "stateUpdate", id, error: code });
          return;
        }
        delay = 4000;
      }
      if (current()) item.timer = setTimeout(poll, delay);
    }
    poll();
  }

  async function handle(data) {
    const { id, op } = data;
    if (signal.aborted || !Number.isSafeInteger(id) || id < 0) return;
    if (op === "unsubscribe") return cancel(id);
    const subscription = typeof op === "string" && op.endsWith(".subscribe");
    const type = subscription ? "stateUpdate" : "stateResult";
    active++;
    try {
      requireState(active <= 32, "RATE_LIMIT");
      const request = validate(data);
      charge(documentKey, request);
      if (subscription) return watch(id, request);
      const result = await run(request);
      if (!signal.aborted) send({ type, id, result: /^(personal|local)\.get$/.test(op) ? result.value : result });
    } catch (error) {
      if (!signal.aborted) send({ type, id, error: codeFor(error) });
    } finally {
      active--;
    }
  }

  return { handle };
}
