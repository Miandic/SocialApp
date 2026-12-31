import assert from "node:assert/strict";
import test from "node:test";
import { socketMessageLimit } from "./network/socket-limits.js";
import { createWebSocket } from "./plugin-websocket.js";

const url = "wss://example.org/live";

function fixture() {
  const port = new EventTarget();
  const commands = [];
  port.postMessage = data => commands.push(structuredClone(data));
  const websocket = createWebSocket(port);
  const emit = (id, event, fields) => port.dispatchEvent(new MessageEvent("message", {
    data: { type: "socketEvent", id, event, ...fields },
  }));
  return { websocket, commands, emit };
}

test("socket handlers see updated state and close is terminal", () => {
  const { websocket, commands, emit } = fixture();
  const socket = websocket(new URL(url));
  assert.equal(socket.readyState, socket.CONNECTING);
  assert.throws(() => socket.send("early"), { name: "InvalidStateError" });
  const events = [];
  socket.onopen = function () {
    events.push([this.readyState, this === socket]);
    this.send("hello");
  };
  socket.onclose = event => events.push([event.target.readyState, event.code, event.reason, event.wasClean]);
  emit(1, "open");
  socket.close(4001, "done");
  assert.equal(socket.readyState, socket.CLOSING);
  socket.close();
  socket.send("late");
  emit(1, "close", { code: 4001, reason: "done", wasClean: true });
  emit(1, "open");
  emit(1, "close");
  assert.deepEqual(events, [[socket.OPEN, true], [socket.CLOSED, 4001, "done", true]]);
  assert.deepEqual(commands, [
    { type: "socket", id: 1, op: "connect", url },
    { type: "socket", id: 1, op: "send", body: "hello" },
    { type: "socket", id: 1, op: "close", code: 4001, reason: "done" },
  ]);
});

test("route text and binary messages by socket and copy only the view's bytes", () => {
  const { websocket, commands, emit } = fixture();
  const a = websocket(url);
  const b = websocket(url);
  const received = [];
  a.onmessage = event => received.push(["a", event.data]);
  b.addEventListener("message", event => received.push(["b", event.data]), { once: true });
  emit(2, "open");
  emit(1, "open");
  const bytes = Uint8Array.of(0, 1, 2, 3);
  b.send(new DataView(bytes.buffer, 1, 2));
  a.send(bytes.buffer);
  bytes.fill(9);
  const slice = Uint8Array.of(1, 2).buffer;
  assert.deepEqual(commands[2], { type: "socket", id: 2, op: "send", body: slice });
  assert.deepEqual(commands[3].body, Uint8Array.of(0, 1, 2, 3).buffer);
  emit(2, "message", { body: slice });
  emit(1, "message", { body: "text" });
  emit(2, "message", { body: "ignored" });
  assert.deepEqual(received, [["b", slice], ["a", "text"]]);
});

test("cancel while connecting and handle denial without reopening", () => {
  const { websocket, commands, emit } = fixture();
  const socket = websocket(url);
  const events = [];
  for (const type of ["open", "message", "error", "close"])
    socket["on" + type] = event => events.push(event.type);
  socket.close();
  emit(1, "open");
  emit(1, "message", { body: "late" });
  emit(1, "error");
  emit(1, "close", { code: 1006 });
  assert.equal(socket.readyState, socket.CLOSED);
  assert.deepEqual(events, ["error", "close"]);
  assert.deepEqual(commands.map(command => command.op), ["connect", "close"]);
});

test("share a byte budget until host acknowledgments or terminal close", () => {
  const { websocket, commands, emit } = fixture();
  const a = websocket(url);
  const b = websocket(url);
  emit(1, "open");
  emit(2, "open");
  const block = new Uint8Array(socketMessageLimit);
  a.send(block);
  b.send("я".repeat(socketMessageLimit / 2));
  assert.throws(() => b.send("x"), /queue full/);
  emit(1, "sent", { bytes: block.byteLength });
  a.send(block);
  assert.throws(() => a.send("x"), /queue full/);
  emit(2, "close", { code: 1006 });
  a.send(block);
  emit(2, "sent", { bytes: block.byteLength });
  assert.throws(() => a.send("x"), /queue full/);
  assert.equal(commands.length, 6);
});

test("even empty messages consume a slot until acknowledged", () => {
  const { websocket, commands, emit } = fixture();
  const a = websocket(url);
  const b = websocket(url);
  emit(1, "open");
  emit(2, "open");
  for (let i = 0; i < 60; i++) a.send("");
  assert.throws(() => b.send(""), /queue full/);
  emit(1, "sent", { bytes: 0 });
  b.send("");
  assert.throws(() => b.send(""), /queue full/);
  emit(1, "close", { code: 1006 });
  b.send("");
  assert.equal(commands.length, 64);
});

test("invalid payloads and close arguments never reach the host", () => {
  const { websocket, commands, emit } = fixture();
  const socket = websocket(url);
  emit(1, "open");
  assert.throws(() => socket.send({}), TypeError);
  assert.throws(() => socket.send("я".repeat(socketMessageLimit / 2 + 1)), RangeError);
  assert.throws(() => socket.send(new Uint8Array(socketMessageLimit + 1)), RangeError);
  assert.throws(() => socket.close(1006), RangeError);
  assert.throws(() => socket.close(1000, "я".repeat(62)), RangeError);
  assert.equal(socket.readyState, socket.OPEN);
  socket.send("я".repeat(socketMessageLimit / 2));
  assert.equal(commands.length, 2);
});
