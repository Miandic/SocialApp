import {
  documentMessageLimit, documentQueueBytes, socketMessageLimit, socketMessageSize, validateClose,
} from "./network/socket-limits.js";

const { CONNECTING, OPEN, CLOSING, CLOSED } = WebSocket;

export function createWebSocket(port) {
  const sockets = new Map();
  // Bound the first hop before the host can enforce its own transport limits.
  let queuedBytes = 0;
  let queuedMessages = 0;
  let sequence = 0;
  port.addEventListener("message", ({ data }) => {
    if (data.type === "socketEvent") sockets.get(data.id)?.(data);
  });

  return function websocket(url) {
    const id = ++sequence;
    const post = (op, fields) => port.postMessage({ type: "socket", id, op, ...fields });
    const socket = new EventTarget();
    const pending = [];
    let state = CONNECTING;
    Object.defineProperty(socket, "readyState", { get: () => state });
    Object.assign(socket, {
      CONNECTING, OPEN, CLOSING, CLOSED,
      send(data) {
        if (state === CONNECTING) throw new DOMException("WebSocket is connecting", "InvalidStateError");
        if (state !== OPEN) return;
        if (typeof data === "string" && data.length > socketMessageLimit)
          throw new RangeError("WebSocket message too large");
        const view = ArrayBuffer.isView(data);
        const bytes = view ? data.byteLength : socketMessageSize(data);
        if (bytes > socketMessageLimit) throw new RangeError("WebSocket message too large");
        if (queuedMessages >= documentMessageLimit || queuedBytes + bytes > documentQueueBytes)
          throw new RangeError("WebSocket send queue full");
        // A view may share a much larger backing buffer.
        const body = view ? new Uint8Array(data.buffer, data.byteOffset, bytes).slice().buffer : data;
        post("send", { body });
        pending.push(bytes);
        queuedMessages++;
        queuedBytes += bytes;
      },
      close(code, reason) {
        validateClose(code, reason);
        if (state >= CLOSING) return;
        state = CLOSING;
        post("close", { code, reason });
      },
    });
    for (const type of ["open", "message", "error", "close"]) {
      const key = "on" + type;
      socket[key] = null;
      socket.addEventListener(type, event => {
        if (typeof socket[key] === "function") socket[key](event);
      });
    }

    post("connect", { url: String(url) });
    sockets.set(id, data => {
      if (data.event === "open" && state === CONNECTING) {
        state = OPEN;
        socket.dispatchEvent(new Event("open"));
      } else if (data.event === "message" && state === OPEN) {
        socket.dispatchEvent(new MessageEvent("message", { data: data.body }));
      } else if (data.event === "sent" && pending.length && pending[0] === data.bytes) {
        queuedMessages--;
        queuedBytes -= pending.shift();
      } else if (data.event === "error" && state !== CLOSED) {
        state = CLOSED;
        socket.dispatchEvent(new Event("error"));
      } else if (data.event === "close") {
        sockets.delete(id);
        queuedMessages -= pending.length;
        for (const bytes of pending) queuedBytes -= bytes;
        pending.length = 0;
        state = CLOSED;
        socket.dispatchEvent(new CloseEvent("close", data));
      }
    });
    return socket;
  };
}
