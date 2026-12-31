import assert from "node:assert/strict";
import test from "node:test";
import { sizes, validate } from "./limits.js";
import { previewState } from "./preview.js";
import { change } from "./storage.js";

function fixture() {
  const preview = previewState();
  return (op, fields = {}) => preview(validate({ op, path: [], ...fields }));
}

test("preview rejects invalid patches atomically and prevents joining a finished session", () => {
  const run = fixture();
  run("session.configure", { rules: { maxPlayers: 2, open: false, onDisconnect: "end" } });
  for (const rules of [
    { maxPlayers: 65 }, { maxPlayers: 0 }, { open: true, emit: 1 }, { overflow: "drop" },
    { onDisconnect: true }, { hostId: "other" }, null,
  ]) assert.throws(() => run("session.configure", { rules }), /INVALID/);
  const session = run("session.get");
  assert.equal(session.rules.open, false);
  assert.equal(session.rules.maxPlayers, 2);
  assert.throws(() => run("session.transferHost", { userId: "other" }), /INVALID/);
  assert.throws(() => run("session.setPermissions", { userId: session.userId, rights: {} }), /INVALID/);
  assert.deepEqual(run("session.leave").participants, []);
  assert.throws(() => run("session.join"), /CONFLICT/);
  assert.throws(() => run("shared.set", { key: "x", value: 1 }), /FORBIDDEN/);
  assert.equal(run("shared.get", { key: "x" }).value, null);
});

test("preview allows replacement at the aggregate quota and keeps rejected compaction atomic", () => {
  const run = fixture();
  const value = { type: "click", data: 1 };
  run("events.append", { value });
  const eventBytes = JSON.stringify(value).length;
  const key = "x";
  const entries = new Map();
  change(entries, { op: "local.set", key, value: "" }, "local");
  const overhead = entries.get(key).size;
  const fill = (n, remaining) => run("local.set", {
    key, path: [String(n)], value: "a".repeat(sizes.local - overhead - remaining),
  });
  for (let i = 1; i <= 3; i++) fill(i, 0);
  fill(4, eventBytes);
  assert.throws(() => fill(4, eventBytes - 1), /QUOTA/);
  assert.throws(() => run("events.compact", { through: 1, value: "x".repeat(100) }), /QUOTA/);
  assert.equal(run("events.read").events.length, 1);
  assert.deepEqual(fill(4, eventBytes + 1), { version: 2 });
  assert.deepEqual(run("events.compact", { through: 1, value: 1 }), { through: 1 });
  assert.equal(fixture()("local.get", { path: ["1"], key }).value, null);
});

test("snapshots share the board's quota and reject stale cursors without clearing later events", () => {
  const run = fixture();
  run("shared.set", { key: "board", value: "x".repeat(sizes.shared - 64) });
  run("events.append", { value: { type: "move", data: 1 } });
  run("events.append", { value: { type: "move", data: 2 } });
  assert.throws(() => run("events.compact", { through: 1, value: "x".repeat(100) }), /QUOTA/);
  assert.throws(() => run("events.compact", { through: 3, value: 3 }), /INVALID/);
  assert.equal(run("events.read").events.length, 2);
  run("events.compact", { through: 1, value: 1 });
  assert.throws(() => run("events.compact", { through: 1, value: 2 }), /CONFLICT/);
  assert.equal(run("events.read").snapshot.value, 1);
  assert.equal(run("events.read", { after: 1 }).snapshot, null);
  assert.deepEqual(run("events.read").events.map(event => event.seq), [2]);
});

test("preview preserves retry IDs after compaction and overflow and reports gaps", () => {
  const run = fixture();
  const event = { value: { type: "vote", data: 1 } };
  const first = { ...event, actionId: crypto.randomUUID() };
  const second = { ...event, actionId: crypto.randomUUID() };
  run("events.append", first);
  run("events.append", second);
  run("events.compact", { through: 1, value: 1 });
  assert.deepEqual(run("events.append", first), { seq: 1 });
  assert.equal(run("events.read").events[0].seq, 2);
  for (let i = 0; i < 9999; i++) run("events.append", event);
  assert.throws(() => run("events.append", event), /QUOTA/);
  assert.equal(run("events.read").droppedThrough, 0);
  run("session.configure", { rules: { overflow: "dropOldest" } });
  run("events.append", event);
  assert.deepEqual(run("events.append", second), { seq: 2 });
  const page = run("events.read");
  assert.equal(page.droppedThrough, 2);
  assert.equal(page.snapshot.through, 1);
  assert.equal(page.events[0].seq, 3);
  assert.equal(page.hasMore, true);
});
