function stateError(code) {
  return Object.assign(new Error(code), { code });
}

// All insertions share one port and one sequence, even across asynchronous runs.
export function createState(port) {
  let sequence = 0;
  const pending = new Map();
  const subscriptions = new Map();
  port.addEventListener("message", ({ data }) => {
    const { type, id, result, error } = data;
    if (type === "stateResult") {
      const request = pending.get(id);
      if (!request) return;
      pending.delete(id);
      if (error) request.reject(stateError(error));
      else request.resolve(result);
    } else if (type === "stateUpdate") {
      const subscription = subscriptions.get(id);
      if (!subscription) return;
      if (error) {
        subscriptions.delete(id);
        subscription.onError?.(stateError(error));
      } else {
        subscription.callback(result);
      }
    }
  });

  return function state(path) {
    function send(id, op, fields) {
      try {
        port.postMessage({ type: "state", id, path, op, ...fields });
      } catch {
        throw stateError("INVALID");
      }
    }

    function request(op, fields) {
      return new Promise((resolve, reject) => {
        const id = ++sequence;
        send(id, op, fields);
        pending.set(id, { resolve, reject });
      });
    }

    function subscribe(op, fields, callback, onError) {
      if (typeof callback !== "function" || (onError !== undefined && typeof onError !== "function")) {
        throw new TypeError("Expected a subscription callback");
      }
      const id = ++sequence;
      send(id, op, fields);
      subscriptions.set(id, { callback, onError });
      return () => {
        if (subscriptions.delete(id)) port.postMessage({ type: "state", id, op: "unsubscribe" });
      };
    }

    function storage(area) {
      const api = {
        get: key => request(area + ".get", { key }),
        set: (key, value, version) => request(area + ".set", { key, value, version }),
        delete: (key, version) => request(area + ".delete", { key, version }),
      };
      if (area !== "local") {
        api.subscribe = (key, callback, onError) => subscribe(area + ".subscribe", { key }, callback, onError);
      }
      return Object.freeze(api);
    }

    return {
      local: storage("local"),
      personal: storage("personal"),
      shared: storage("shared"),
      session: Object.freeze({
        get: () => request("session.get"),
        join: () => request("session.join"),
        leave: () => request("session.leave"),
        configure: rules => request("session.configure", { rules }),
        setPermissions: (userId, rights) => request("session.setPermissions", { userId, rights }),
        transferHost: userId => request("session.transferHost", { userId }),
        end: () => request("session.end"),
        subscribe: (callback, onError) => subscribe("session.subscribe", {}, callback, onError),
      }),
      events: Object.freeze({
        append: (type, data, actionId) => request("events.append", { value: { type, data }, actionId }),
        read: (after = 0) => request("events.read", { after }),
        compact: (through, value) => request("events.compact", { through, value }),
        subscribe: (after, callback, onError) => subscribe("events.subscribe", { after }, callback, onError),
      }),
    };
  };
}
