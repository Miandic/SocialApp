import { requestLimit } from "./network/request.js";

// This adapter runs in the sandbox. The host validates every message independently.
export function createFetch(port) {
  const pending = new Map();
  let sequence = 0;
  port.addEventListener("message", ({ data }) => {
    if (data.type === "fetchResult") pending.get(data.id)?.(data);
  });

  return async function fetch(url, { method, headers, body, signal } = {}) {
    signal?.throwIfAborted();
    const request = new Request(url, { method, headers, body });
    const payload = request.body ? await request.blob() : null;
    if (payload?.size > requestLimit) throw new RangeError("Request body too large");
    const bytes = payload ? await payload.arrayBuffer() : null;
    signal?.throwIfAborted();
    const id = ++sequence;
    const abort = () => {
      port.postMessage({ type: "abort", id });
      pending.get(id)?.({ error: "Aborted" });
    };
    try {
      const result = await new Promise((resolve) => {
        pending.set(id, resolve);
        signal?.addEventListener("abort", abort, { once: true });
        port.postMessage({
          type: "fetch", id, url: request.url, method: request.method,
          headers: Array.from(request.headers), body: bytes,
        }, bytes ? [bytes] : []);
      });
      signal?.throwIfAborted();
      if (result.error) throw new TypeError(result.error);
      const empty = request.method === "HEAD" || [204, 205, 304].includes(result.status);
      return new Response(empty ? null : result.body, result);
    } finally {
      pending.delete(id);
      signal?.removeEventListener("abort", abort);
    }
  };
}
