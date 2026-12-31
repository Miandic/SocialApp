import assert from "node:assert/strict";
import test from "node:test";
import { createState } from "./plugin-state.js";

function fixture() {
  const port = new EventTarget();
  const commands = [];
  port.postMessage = data => commands.push(structuredClone(data));
  const emit = (type, id, result, error) => port.dispatchEvent(new MessageEvent("message", {
    data: { type, id, result, error },
  }));
  return { port, commands, emit };
}

test("the actual sandbox scopes root and nested runs independently of DOM prefixes", async () => {
  const { port, commands, emit } = fixture();
  globalThis.document = { currentScript: { hostPort: port, media: { files: [] } } };
  try {
    await import("./plugin-api.js");
  } finally {
    delete globalThis.document;
  }
  const root = globalThis.plugin;
  const nested = root.run("a", parent => parent.run("b", child => child));
  const flat = root.run("a-b", child => child);
  assert.equal(flat.id("play"), nested.id("play"));
  assert.equal(root.local.subscribe, undefined);
  const reads = [root, nested, flat].map(plugin => plugin.local.get("volume"));
  assert.deepEqual(commands.map(({ path }) => path), [[], ["a", "b"], ["a-b"]]);
  emit("fetchResult", 1, "wrong protocol");
  emit("stateResult", 3, 0);
  emit("stateResult", 1, null);
  emit("stateResult", 2, 0.5);
  assert.deepEqual(await Promise.all(reads), [null, 0.5, 0]);
});

test("shared writes pass expected versions and surface stable error codes", async () => {
  const { port, commands, emit } = fixture();
  const { shared } = createState(port)(["game"]);
  const write = shared.set("board", [2], 0);
  assert.deepEqual(commands[0], {
    type: "state", id: 1, path: ["game"], op: "shared.set", key: "board", value: [2], version: 0,
  });
  emit("stateResult", 1, { version: 1 });
  assert.deepEqual(await write, { version: 1 });
  const remove = shared.delete("board", 0);
  assert.equal(commands[1].version, 0);
  emit("stateResult", 2, undefined, "CONFLICT");
  await assert.rejects(remove, { code: "CONFLICT" });
  await assert.rejects(shared.set("board", () => {}), { code: "INVALID" });
  assert.equal(commands.length, 2);
});

test("subscriptions isolate updates and ignore late delivery after unsubscribe or failure", () => {
  const { port, commands, emit } = fixture();
  const { personal, session, events } = createState(port)([]);
  const updates = [];
  const receive = result => updates.push(result);
  const stop = personal.subscribe("progress", receive);
  const leave = session.subscribe(receive, error => updates.push(error.code));
  const cancel = events.subscribe(7, receive);
  assert.equal(commands[2].after, 7);
  emit("stateUpdate", 1, null);
  emit("stateUpdate", 2, { userId: "viewer" });
  emit("stateUpdate", 1, 0);
  stop();
  stop();
  emit("stateUpdate", 1, "late");
  emit("stateUpdate", 2, undefined, "FORBIDDEN");
  emit("stateUpdate", 2, "late");
  leave();
  cancel();
  emit("stateUpdate", 3, "late");
  assert.deepEqual(updates, [null, { userId: "viewer" }, 0, "FORBIDDEN"]);
  assert.deepEqual(commands.slice(3), [
    { type: "state", id: 1, op: "unsubscribe" },
    { type: "state", id: 3, op: "unsubscribe" },
  ]);
  assert.throws(() => session.subscribe(null), TypeError);
});

test("session and event commands keep actor, action ID, cursor and snapshot distinct", async () => {
  const { port, commands, emit } = fixture();
  const { session, events } = createState(port)([]);
  const rights = { write: false, emit: true };
  const actionId = crypto.randomUUID();
  const calls = [
    session.get(), session.configure({ open: true }), session.setPermissions("a", rights),
    session.transferHost("a"), events.append("vote", 2, actionId), events.read(), events.compact(7, [2]),
  ];
  assert.deepEqual(commands.map(({ type, id, path, ...fields }) => fields), [
    { op: "session.get" }, { op: "session.configure", rules: { open: true } },
    { op: "session.setPermissions", userId: "a", rights }, { op: "session.transferHost", userId: "a" },
    { op: "events.append", value: { type: "vote", data: 2 }, actionId },
    { op: "events.read", after: 0 }, { op: "events.compact", through: 7, value: [2] },
  ]);
  for (const { id } of commands) emit("stateResult", id, {});
  await Promise.all(calls);
});
