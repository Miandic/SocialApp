import assert from "node:assert/strict";
import test from "node:test";
import { createNetwork } from "./index.js";
import { activate } from "./limits.js";
import { socketMessageLimit } from "./socket-limits.js";

const url = "wss://echo.example:9443/path?secret=hidden";
const failure = [
  { type: "socketEvent", id: 1, event: "error" },
  { type: "socketEvent", id: 1, event: "close", code: 1006, reason: "", wasClean: false },
];

function fixture(t, options = {}) {
  const replies = [];
  const sockets = [];
  const session = createNetwork({
    key: t.name, authorize: () => true, onChange() {},
    createSocket(href) {
      assert.equal(href, url);
      const socket = {
        readyState: 0, bufferedAmount: 0,
        send: t.mock.fn(), close: t.mock.fn(), terminate: t.mock.fn(),
        open() { this.readyState = 1; this.onopen(); },
      };
      sockets.push(socket);
      return socket;
    },
    ...options,
  });
  t.after(() => session.close());
  const run = (op, data = {}) => session.handle({ type: "socket", id: 1, op, ...data }, event => replies.push(event));
  const connect = (id = 1) => run("connect", { id, url });
  return { session, replies, sockets, run, connect };
}

test("require explicit consent and reject HTTP and invalid destinations before consent", async t => {
  const authorize = t.mock.fn(() => false);
  const { run, replies, sockets, connect } = fixture(t, { authorize });
  for (const address of ["https://echo.example", "wss://user@echo.example", "wss://echo.example/#fragment"])
    await run("connect", { url: address });
  assert.equal(authorize.mock.callCount(), 0);
  await connect();
  assert.equal(authorize.mock.calls[0].arguments[0], "wss://echo.example:9443");
  assert.equal(sockets.length, 0);
  assert.deepEqual(replies, Array(4).fill(failure).flat());
});

test("exchange text and bytes, count UTF-8 bytes, preserve the remote close event", async t => {
  const { run, session, replies, sockets, connect } = fixture(t);
  await connect();
  await connect();
  assert.equal(sockets.length, 1);
  const [socket] = sockets;
  assert.equal(socket.binaryType, "arraybuffer");
  socket.open();
  const bytes = new Uint8Array([0, 255]).buffer;
  for (const body of ["Я", bytes]) {
    await run("send", { body });
    assert.deepEqual(replies.at(-1), { type: "socketEvent", id: 1, event: "sent", bytes: 2 });
    socket.onmessage({ data: body });
    assert.deepEqual(replies.at(-1), { type: "socketEvent", id: 1, event: "message", body });
  }
  assert.deepEqual(socket.send.mock.calls.map(call => call.arguments[0]), ["Я", bytes]);
  assert.deepEqual(session.snapshot(), {
    requests: 0, active: 1, sockets: 1, activeSockets: 1, sent: 4, received: 4, origins: ["wss://echo.example:9443"],
  });
  await run("close", { code: 3001, reason: "bye" });
  assert.deepEqual(socket.close.mock.calls[0].arguments, [3001, "bye"]);
  const end = { code: 3001, reason: "bye", wasClean: true };
  socket.onclose(end);
  assert.deepEqual(replies.map(event => event.event), ["open", "sent", "message", "sent", "message", "close"]);
  assert.deepEqual(replies.at(-1), { type: "socketEvent", id: 1, event: "close", ...end });
  assert.equal(session.snapshot().active, 0);
});

test("close or stop during consent cancels the prompt and ignores late grants", async t => {
  let signal;
  const { session, run, replies, connect, sockets } = fixture(t, {
    authorize: (_, pending) => new Promise(resolve => {
      signal = pending;
      signal.addEventListener("abort", () => resolve(true));
    }),
  });
  for (const cancel of [() => run("close"), session.stop, session.close]) {
    const task = connect();
    cancel();
    assert.ok(signal.aborted);
    await task;
  }
  assert.deepEqual(replies, [...failure, ...failure]);
  assert.equal(sockets.length, 0);
});

test("abort connecting and open sockets exactly once and suppress events after disposal", async t => {
  const { session, replies, connect, sockets } = fixture(t);
  await connect();
  await connect(2);
  sockets[1].open();
  const late = sockets[0].onopen;
  session.stop();
  late();
  assert.deepEqual(replies.map(item => item.event), ["open", "error", "close", "error", "close"]);
  await connect();
  session.close();
  assert.equal(replies.length, 5);
  for (const socket of sockets) assert.equal(socket.terminate.mock.callCount(), 1);
  assert.equal(session.snapshot().activeSockets, 0);
});

test("bound connection and closing waits and never leak transport errors", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { run, replies, sockets, connect } = fixture(t);
  await connect();
  t.mock.timers.tick(15000);
  await connect();
  sockets[1].onerror(new Error(url));
  await connect();
  sockets[2].open();
  await run("close");
  t.mock.timers.tick(5000);
  assert.deepEqual(replies, [...failure, ...failure, { type: "socketEvent", id: 1, event: "open" }, ...failure]);
  assert.equal(sockets.length, 3);
});

test("reject forged commands and count oversized inbound messages without forwarding", async t => {
  const { run, replies, sockets, session, connect } = fixture(t);
  for (const command of [
    () => run("send", { body: 42 }),
    () => run("send", { body: "я".repeat(socketMessageLimit / 2 + 1) }),
    () => run("close", { code: 1006 }),
    () => run("close", { reason: "я".repeat(62) }),
    () => sockets.at(-1).onmessage({ data: new ArrayBuffer(socketMessageLimit + 1) }),
    () => sockets.at(-1).onmessage({ data: null, size: socketMessageLimit + 2 }),
  ]) {
    await connect();
    const socket = sockets.at(-1);
    socket.open();
    await command();
    assert.deepEqual(replies.slice(-2), failure);
    assert.equal(socket.send.mock.callCount(), 0);
    assert.equal(socket.close.mock.callCount(), 0);
  }
  assert.equal(session.snapshot().received, 2 * socketMessageLimit + 3);
});

test("count the final dropped packet on bridge queue overflow without delivering it", async t => {
  const { session, replies, sockets, connect } = fixture(t);
  await connect();
  sockets[0].open();
  sockets[0].onmessage({ data: null, size: 12 });
  assert.equal(session.snapshot().received, 12);
  assert.deepEqual(replies.slice(1), failure);
});

test("share concurrency and traffic with HTTP and aggregate queued bytes across frames", async t => {
  const first = fixture(t);
  const second = fixture(t);
  const http = activate(t.name);
  await first.connect();
  first.sockets[0].open();
  first.sockets[0].bufferedAmount = 512 * 1024;
  await second.connect();
  second.sockets[0].open();
  await second.connect(2);
  await second.connect(3);
  assert.equal(second.sockets.length, 2);
  await second.run("send", { body: "x" });
  assert.deepEqual(second.replies.slice(-2), failure);
  assert.ok(http.charge(16 * 1024 ** 2));
  first.sockets[0].onmessage({ data: "x" });
  assert.deepEqual(first.replies.slice(-2), failure);
  http.release();
});

test("aggregate queued socket writes for the tab until they drain", t => {
  const slots = Array.from({ length: 5 }, (_, i) => activate(i));
  const sockets = slots.map((slot, i) => {
    const socket = { bufferedAmount: i < 4 ? 512 * 1024 : 0 };
    slot.track(socket);
    return socket;
  });
  assert.equal(slots[4].message(1), false);
  sockets[0].bufferedAmount--;
  assert.ok(slots[4].message(1));
  for (const slot of slots) slot.release();
});

test("message rates span both directions, survive frame teardown and expire for document and tab", t => {
  let now = 100000;
  t.mock.method(performance, "now", () => now);
  for (let i = 0; i < 4; i++) {
    const slot = activate(i);
    for (let j = 0; j < 60; j++) assert.ok(slot.message(0, j % 2 === 0));
    slot.release();
    const next = activate(i);
    assert.equal(next.message(0), false);
    next.release();
  }
  const extra = activate(5);
  assert.equal(extra.message(0), false);
  now += 1000;
  assert.ok(extra.message(0));
  extra.release();
});
