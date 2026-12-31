import { t } from "../shared/i18n.js";
import { messenger } from "../api.js";
import { decodeMessage, messageStore } from "./messages.js";

// One instance per authenticated device. Leaving the Chats view only removes
// its listeners; device approvals and session notifications still arrive.
export function connect(device, keys, signal, notify) {
  const listeners = new Set();
  const pending = new Map();
  const store = messageStore(device, keys, send, signal);
  let socket;
  let retry;
  let queue = Promise.resolve();
  let connected = false;

  function send(message) {
    if (signal.aborted || socket.readyState !== WebSocket.OPEN) {
      if (message.type === "typing" || message.type === "mark_read") return;
      throw new Error(t("Chat disconnected. Please retry."));
    }
    if (!message.media_ids?.length) return socket.send(JSON.stringify(message));
    // A reference can expire between editing and committing the message.
    // Keep the draft until its references and ciphertext commit together.
    const request_id = crypto.randomUUID();
    socket.send(JSON.stringify({ ...message, request_id }));
    return new Promise((resolve, reject) => {
      function finish(ok) {
        clearTimeout(timer);
        pending.delete(request_id);
        if (ok) resolve();
        else reject(new Error(ok === false ? t("Could not save the message with these files.")
          : t("Delivery not confirmed. Check the chat before retrying.")));
      }
      const timer = setTimeout(finish, 30_000);
      pending.set(request_id, finish);
    });
  }

  function disconnected() {
    for (const finish of pending.values()) finish();
  }

  function emit(event) {
    if (signal.aborted) return;
    notify(event);
    for (const listener of listeners) listener(event);
  }

  async function receive(data) {
    if (signal.aborted) return;
    const event = JSON.parse(data);
    if (event.type === "message_result") {
      pending.get(event.request_id)?.(event.ok);
      return;
    }
    if (event.type === "new_message") {
      store.observe(event);
      emit(await decodeMessage(event, keys));
    } else {
      emit(event);
    }
  }

  function open() {
    if (signal.aborted) return;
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
      disconnected();
      store.invalidate();
      emit({ type: "disconnected" });
      if (!signal.aborted) retry = setTimeout(open, 3000);
    };
  }

  signal.addEventListener(
    "abort",
    () => {
      clearTimeout(retry);
      disconnected();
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
