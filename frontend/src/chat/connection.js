import { t } from "../shared/i18n.js";
import { messenger } from "../api.js";
import { decodeMessage, messageStore } from "./messages.js";

// One instance per authenticated device. Leaving the Chats view only removes
// its listeners; device approvals and session notifications still arrive.
export function connect(device, keys, signal, notify) {
  const listeners = new Set();
  const store = messageStore(device, keys, send);
  let socket;
  let retry;
  let queue = Promise.resolve();
  let connected = false;

  function send(message) {
    if (signal.aborted || socket.readyState !== WebSocket.OPEN) {
      if (message.type === "typing" || message.type === "mark_read") return;
      throw new Error(t("Chat disconnected. Please retry."));
    }
    socket.send(JSON.stringify(message));
  }

  function emit(event) {
    if (signal.aborted) return;
    notify(event);
    for (const listener of listeners) listener(event);
  }

  async function receive(data) {
    if (signal.aborted) return;
    const event = JSON.parse(data);
    if (event.type === "new_message") {
      store.observe(event);
      emit(await decodeMessage(event, keys));
    } else {
      emit(event);
    }
  }

  function open() {
    socket = messenger.connectWs(device.id);
    socket.onopen = () => {
      console.log("[WS] Connected");
      emit({ type: connected ? "reconnected" : "connected" });
      connected = true;
    };
    socket.onmessage = (event) => {
      // Decryption is asynchronous. Dispatch receipts and deletions in wire order.
      queue = queue.then(() => receive(event.data)).catch((err) => console.error("[WS]", err));
    };
    socket.onclose = () => {
      store.invalidate();
      emit({ type: "disconnected" });
      if (!signal.aborted) retry = setTimeout(open, 3000);
    };
  }

  signal.addEventListener(
    "abort",
    () => {
      clearTimeout(retry);
      listeners.clear();
      socket.onmessage = socket.onclose = socket.onopen = null;
      socket.close();
    },
    { once: true },
  );
  open();

  return {
    device,
    keys,
    ...store,
    send,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    signal,
  };
}
