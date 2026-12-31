import { byteLength, requireState, sizes } from "./limits.js";
import { change } from "./storage.js";

const documentLimit = 4 * sizes.local;
const eventLimit = 2 * sizes.local;
const maxEvents = 10000;
const boolean = value => typeof value === "boolean";
const rules = {
  open: boolean,
  emit: boolean,
  write: boolean,
  maxPlayers: value => Number.isInteger(value) && value >= 1 && value <= 64,
  onDisconnect: value => ["wait", "transfer", "end"].includes(value),
  overflow: value => ["reject", "dropOldest"].includes(value),
};

function updateSession(session, action, request) {
  if (action === "get") return session;
  requireState(!session.ended, "CONFLICT");
  if (action === "configure") {
    const patch = request.rules;
    requireState(patch && typeof patch === "object" && !Array.isArray(patch));
    for (const [key, value] of Object.entries(patch)) {
      requireState(Object.hasOwn(rules, key) && rules[key](value));
    }
    session.rules = { ...session.rules, ...patch };
  }
  if (action === "setPermissions" || action === "transferHost") {
    requireState(request.userId === session.userId);
    if (action === "setPermissions") {
      const { write, emit } = request.rights ?? {};
      requireState(boolean(write) && boolean(emit));
      // The sole participant is the host and retains both effective rights.
    }
  }
  if (action === "leave") session.participants = [];
  if (action === "end" || action === "leave") session.ended = true;
  return session;
}

// Editor runs are disposable single-player sessions. They never inherit a
// published document ID, session membership or a persistent storage key.
export function previewState() {
  const instances = new Map();
  const userId = "preview";
  let used = 0;
  let eventCount = 0;
  return request => {
    const path = JSON.stringify(request.path);
    if (!instances.has(path)) {
      requireState(instances.size < 64, "QUOTA");
      instances.set(path, {
        local: new Map(), personal: new Map(), shared: new Map(),
        seq: 0, events: [], actions: new Map(), droppedThrough: 0, bytes: 0,
        session: {
          userId, hostId: userId, authorId: userId, ended: false,
          participants: [{ userId, write: true, emit: true }],
          rules: { open: true, write: false, emit: false, maxPlayers: 64, onDisconnect: "wait", overflow: "reject" },
        },
      });
    }
    const state = instances.get(path);
    const { session } = state;
    const { op, actionId, value, through, after } = request;
    const [area, action] = op.split(".");
    if (area === "session") return updateSession(session, action, request);
    if (area === "shared" || area === "events")
      requireState(!session.ended || action === "get" || action === "read", "FORBIDDEN");
    if (area !== "events") {
      const entries = state[area];
      const previous = entries.get(request.key)?.size ?? 0;
      const result = change(entries, request, area, documentLimit - used);
      used += (entries.get(request.key)?.size ?? 0) - previous;
      return result;
    }

    // Account for replaced data before modifying the log. A rejected operation
    // must preserve both the current snapshot and every unprocessed event.
    function replacePrefix(count, released, growth) {
      requireState(used - released + growth <= documentLimit, "QUOTA");
      state.events.splice(0, count);
      eventCount -= count;
      state.bytes -= released;
      used += growth - released;
    }

    if (action === "append") {
      if (state.actions.has(actionId)) return { seq: state.actions.get(actionId) };
      const size = byteLength(JSON.stringify(value));
      let count = 0;
      let released = 0;
      while (state.events.length - count >= maxEvents || state.bytes - released + size > eventLimit) {
        requireState(session.rules.overflow === "dropOldest", "QUOTA");
        released += state.events[count++].size;
      }
      const dropped = state.events[count - 1]?.seq;
      requireState(eventCount - count < 4 * maxEvents, "QUOTA");
      replacePrefix(count, released, size);
      if (dropped) state.droppedThrough = dropped;
      state.events.push({ seq: ++state.seq, userId, value, size });
      eventCount++;
      state.actions.set(actionId, state.seq);
      if (state.actions.size > 2 * maxEvents) state.actions.delete(state.actions.keys().next().value);
      state.bytes += size;
      return { seq: state.seq };
    }
    // The empty key is reserved for the snapshot, which shares the board's quota.
    const snapshot = state.shared.get("");
    if (action === "compact") {
      requireState(through > 0 && through <= state.seq && through >= state.droppedThrough);
      requireState(through > (snapshot?.through ?? 0), "CONFLICT");
      const size = byteLength(JSON.stringify(value));
      let count = 0;
      let released = 0;
      while (state.events[count]?.seq <= through) released += state.events[count++].size;
      const growth = size - (snapshot?.size ?? 0);
      const sharedBytes = [...state.shared.values()].reduce((sum, item) => sum + item.size, 0);
      requireState((snapshot || state.shared.size < 128) && sharedBytes + growth <= sizes.shared, "QUOTA");
      replacePrefix(count, released, growth);
      state.shared.set("", { through, value, size });
      return { through };
    }
    const events = state.events.filter(event => event.seq > after);
    return {
      events: events.slice(0, 100),
      snapshot: snapshot?.through > after ? snapshot : null,
      hasMore: events.length > 100, droppedThrough: state.droppedThrough,
    };
  };
}
