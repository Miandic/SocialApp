import { activate } from "./limits.js";
import { socketDestination } from "./request.js";
import { socketMessageLimit, socketMessageSize, validateClose } from "./socket-limits.js";

export function createSockets({ key, authorize, createSocket, stats, origins, notify, reportProgress, canStart }) {
  const sockets = new Map();

  async function connect({ id, url }, emit) {
    const controller = new AbortController();
    let slot;
    let socket;
    let timer;
    let closing = false;
    let finished = false;

    function finish({ code, reason, wasClean } = {}) {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      sockets.delete(id);
      controller.abort();
      if (socket) {
        socket.onopen = socket.onmessage = socket.onerror = socket.onclose = null;
        if (socket.terminate) socket.terminate();
        else if (socket.readyState < 2) socket.close();
      }
      if (slot) {
        slot.release();
        stats.active--;
        stats.activeSockets--;
        notify();
      }
      if (code === undefined) {
        emit({ event: "error" });
        emit({ event: "close", code: 1006, reason: "", wasClean: false });
      } else {
        emit({ event: "close", code, reason, wasClean });
      }
    }

    function receive({ data, size }) {
      if (finished) return;
      try {
        // The bridge reports only the size on message or queue overflow.
        const discarded = data === null && Number.isSafeInteger(size) && size >= 0;
        const bytes = discarded ? size : socketMessageSize(data);
        // Even discarded incoming messages have already crossed the network.
        stats.received += bytes;
        if (!slot.charge(bytes, true) || discarded || bytes > socketMessageLimit || !slot.message(bytes, true))
          return finish();
        reportProgress();
        if (!closing) emit({ event: "message", body: data });
      } catch {
        finish();
      }
    }

    function command({ op, body, code, reason }) {
      if (closing) return;
      try {
        if (op === "close") {
          validateClose(code, reason);
          if (!socket || socket.readyState === 0) return finish();
          closing = true;
          clearTimeout(timer);
          timer = setTimeout(finish, 5000);
          socket.close(code, reason);
        } else if (op === "send") {
          if (socket?.readyState !== 1 || (typeof body === "string" && body.length > socketMessageLimit))
            return finish();
          const bytes = socketMessageSize(body);
          if (bytes > socketMessageLimit || !slot.message(bytes) || !slot.charge(bytes)) return finish();
          socket.send(body, bytes);
          stats.sent += bytes;
          emit({ event: "sent", bytes });
          reportProgress();
        }
      } catch {
        finish();
      }
    }

    try {
      if (!canStart()) return finish();
      const target = socketDestination(url);
      sockets.set(id, { command, finish });
      if (await authorize(target.origin, controller.signal) !== true || finished) return finish();
      slot = activate(key);
      if (!slot) return finish();
      origins.add(target.origin);
      stats.sockets++;
      stats.activeSockets++;
      stats.active++;
      notify();
      if (!slot.charge(0)) return finish();
      socket = createSocket(target.href);
      slot.track(socket);
      socket.binaryType = "arraybuffer";
      timer = setTimeout(finish, 15000);
      socket.onopen = () => {
        if (finished || closing) return;
        clearTimeout(timer);
        emit({ event: "open" });
      };
      socket.onmessage = receive;
      socket.onclose = finish;
      socket.onerror = () => finish();
    } catch {
      // Transport failures may include the URL or browser diagnostics.
      finish();
    }
  }

  return {
    get size() { return sockets.size; },
    handle(data, emit) {
      const current = sockets.get(data.id);
      if (data.op === "connect") {
        if (!current) return connect(data, emit);
      } else current?.command(data);
    },
    stop() {
      for (const socket of sockets.values()) socket.finish();
    },
  };
}
