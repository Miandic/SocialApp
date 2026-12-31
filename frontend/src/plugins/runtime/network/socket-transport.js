import bridge from "./socket-frame.html?raw";
import { socketMessageLimit } from "./socket-limits.js";
import { addressSpace } from "./request.js";

const bridgeUrl = "data:text/html;charset=utf-8," + encodeURIComponent(bridge);

// Use the exact mode approved by the host. A failed isolated connection must
// never be retried with browser credentials.
export function createSocket(url, isolated = true) {
  const frame = document.createElement("iframe");
  frame.hidden = true;
  if (isolated) frame.credentialless = true;
  frame.sandbox = "allow-scripts";
  // Only this fixed, opaque transport may request the browser's additional
  // permission, and only for the local destination approved by the user.
  const space = addressSpace(new URL(url).hostname);
  if (space === "loopback") frame.allow = "loopback-network *";
  if (space === "local") frame.allow = "local-network *";
  frame.referrerPolicy = "no-referrer";
  frame.src = bridgeUrl;
  const { port1: port, port2: endpoint } = new MessageChannel();
  let pending = 0;
  let buffered = 0;
  const socket = {
    readyState: WebSocket.CONNECTING,
    // Account for writes in transit to the broker as well as native buffering.
    get bufferedAmount() { return pending + buffered; },
    send(body, bytes) {
      pending += bytes;
      port.postMessage({ op: "send", body, bytes }, body instanceof ArrayBuffer ? [body] : []);
    },
    close(code, reason) {
      socket.readyState = WebSocket.CLOSING;
      port.postMessage({ op: "close", code, reason });
    },
    terminate() {
      socket.readyState = WebSocket.CLOSED;
      port.close();
      endpoint.close();
      frame.remove();
    },
  };
  port.onmessage = ({ data }) => {
    switch (data.event) {
      case "open":
        socket.readyState = WebSocket.OPEN;
        socket.onopen?.();
        break;
      case "message":
        port.postMessage({ op: "received", bytes: data.size });
        socket.onmessage?.(data);
        break;
      case "buffer":
        pending -= data.sent;
        buffered = data.buffered;
        break;
      case "close":
        socket.readyState = WebSocket.CLOSED;
        socket.onclose?.(data);
        break;
      case "error":
        socket.onerror?.();
        break;
    }
  };
  frame.onload = () => {
    frame.onload = null;
    if (socket.readyState !== WebSocket.CONNECTING) return;
    frame.contentWindow.postMessage({ url, isolated, limit: socketMessageLimit }, "*", [endpoint]);
  };
  document.body.append(frame);
  return socket;
}
