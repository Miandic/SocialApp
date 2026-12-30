import { activate, reserve } from "./limits.js";
import { validate } from "./request.js";
import { createSockets } from "./sockets.js";

export { addressSpace, normalizeOrigin } from "./request.js";

const responseLimit = 4 * 1024 ** 2;

async function readBody(response, signal, receive) {
  if (!response.body) return new ArrayBuffer(0);
  const reader = response.body.getReader();
  let bytes = new Uint8Array(0);
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    signal.throwIfAborted();
    if (done) return bytes.buffer.slice(0, size);
    const end = size + value.byteLength;
    if (!receive(value.byteLength) || end > responseLimit) {
      reader.cancel().catch(() => {});
      throw new RangeError();
    }
    if (end > bytes.length) {
      const next = new Uint8Array(Math.min(responseLimit, Math.max(end, 4096, bytes.length * 2)));
      next.set(bytes);
      bytes = next;
    }
    bytes.set(value, size);
    size = end;
  }
}

export function createNetwork({ key, authorize, onChange, createSocket }) {
  const pending = new Map();
  const origins = new Set();
  const stats = { requests: 0, sockets: 0, activeSockets: 0, sent: 0, received: 0, active: 0 };
  let progress;
  let closed = false;
  const sockets = createSockets({ key, authorize, createSocket, stats, origins, notify, reportProgress, canStart });

  function canStart() {
    return reserve(key) && pending.size + sockets.size - stats.active < 4;
  }

  function reportProgress() {
    progress ??= setTimeout(notify, 200);
  }

  function notify() {
    clearTimeout(progress);
    progress = undefined;
    if (!closed) onChange();
  }

  async function handle(data, send) {
    const id = data?.id;
    if (closed || !Number.isSafeInteger(id) || id < 0) return;
    if (data.type === "socket") return sockets.handle(data, result => {
      if (!closed) send({ type: "socketEvent", id, ...result });
    });
    if (data.type === "abort") {
      pending.get(id)?.abort();
      return;
    }
    if (data.type !== "fetch" || pending.has(id)) return;
    const reply = result => {
      if (!closed) send({ type: "fetchResult", id, ...result });
    };
    if (!canStart())
      return reply({ error: "Request limit exceeded" });

    const controller = new AbortController();
    const { signal } = controller;
    let timer;
    let slot;
    let result = { error: "Invalid request" };
    try {
      const { url, options } = validate(data);
      pending.set(id, controller);
      result.error = "Network access denied";
      if (await authorize(url.origin, signal) !== true || signal.aborted) return;
      slot = activate(key);
      result.error = "Request limit exceeded";
      if (!slot) return;
      const sent = options.body?.byteLength ?? 0;
      result.error = "Traffic limit exceeded";
      if (!slot.charge(sent)) return;

      timer = setTimeout(() => controller.abort("Timeout"), 15000);
      origins.add(url.origin);
      stats.requests++;
      stats.sent += sent;
      stats.active++;
      notify();
      result.error = "Network request failed";
      // Only validated plugin data enters Fetch. Never use the authenticated API client.
      const response = await fetch(url.href, {
        ...options, signal, mode: "cors", credentials: "omit", redirect: "error",
        referrerPolicy: "no-referrer", cache: "no-store",
      });
      signal.throwIfAborted();
      const body = await readBody(response, signal, bytes => {
        stats.received += bytes;
        reportProgress();
        return slot.charge(bytes, true);
      });
      const { status, statusText, headers } = response;
      result = { body, status, statusText, headers: Array.from(headers) };
    } catch (error) {
      // Never forward browser errors containing URLs or user-supplied values.
      if (error instanceof RangeError) result.error = "Traffic limit exceeded";
    } finally {
      clearTimeout(timer);
      slot?.release();
      pending.delete(id);
      if (timer !== undefined) {
        stats.active--;
        notify();
      }
      if (signal.aborted) result = { error: signal.reason === "Timeout" ? "Timeout" : "Aborted" };
      reply(result);
    }
  }

  function stop() {
    for (const controller of pending.values()) controller.abort();
    sockets.stop();
  }

  return {
    handle,
    stop,
    close() {
      closed = true;
      clearTimeout(progress);
      stop();
    },
    snapshot: () => ({ ...stats, origins: [...origins] }),
  };
}
