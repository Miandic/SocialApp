import { useImperativeHandle, useLayoutEffect, useReducer, useState } from "react";
import ContextPopup from "../../shared/ContextPopup.jsx";
import { t } from "../../shared/i18n.js";
import { createNetwork } from "./network/index.js";
import { isSocketOrigin, supportsSocketIsolation } from "./network/request.js";
import { createSocket } from "./network/socket-transport.js";
import { createPermissions, declaredOrigins, permissionKey } from "./permissions.js";
import { NetworkActivity, NetworkPrompt } from "./NetworkPanels.jsx";

// One instance per immutable snapshot. The editor never inherits a published grant.
export default function DocumentNetwork({ documentKey, source, onReady, onMenu, activityRef, onError, children, fallback }) {
  const [, update] = useReducer(value => value + 1, 0);
  const [session, setSession] = useState(null);
  const [error, setError] = useState("");
  const [menu, setMenu] = useState(null);
  const [activity, setActivity] = useState(false);
  useImperativeHandle(activityRef, () => session ? () => setActivity(true) : null, [session]);

  useLayoutEffect(() => {
    let disposed = false;
    let network;
    const lifetime = new AbortController();
    function notify() {
      if (!disposed) update();
    }
    async function prepare() {
      const key = await permissionKey(documentKey, source).catch(() => null);
      if (disposed) return;
      let origins;
      try {
        origins = declaredOrigins(source.js);
      } catch {
        const message = t("Invalid @connect declaration");
        setError(message);
        onError?.({ message });
        return;
      }
      // Pin the transport and the scope of consent together for this document.
      const isolateSockets = supportsSocketIsolation();
      const permissions = createPermissions(key, origins, notify, isolateSockets);
      network = createNetwork({
        key: documentKey ?? "preview", authorize: permissions.authorize, onChange: notify,
        createSocket: url => createSocket(url, isolateSockets),
      });
      function revoke(clearSaved) {
        network.stop();
        permissions.revoke(clearSaved);
      }
      if (key) {
        window.addEventListener("storage", event => {
          if ((event.key === key || event.key === null) && event.newValue === null) revoke(false);
        }, { signal: lifetime.signal });
      }
      setSession({ network, permissions, isolateSockets, canRemember: !!key, revoke });
      // The editor hides a pending preview until it can display a frame or a prompt.
      if (permissions.beforeRun.length) onReady?.();
    }
    prepare();
    return () => {
      disposed = true;
      lifetime.abort();
      network?.close();
    };
  }, []);

  if (error) return fallback ?? <div className="plugin-error" role="alert">{error}</div>;
  if (!session) return null;
  const { network, permissions, isolateSockets, canRemember } = session;
  const beforeRun = permissions.beforeRun;
  const next = permissions.next();
  const origins = next ? [next] : beforeRun;

  return (
    <>
      {origins.length > 0 && (
        <NetworkPrompt
          key={JSON.stringify(origins)}
          origins={origins}
          unisolated={!isolateSockets && origins.some(isSocketOrigin)}
          onMenu={onMenu}
          canRemember={canRemember}
          onDecision={(allowed, remember) => permissions.decide(origins, allowed, remember)}
        />
      )}
      {fallback ? (
        <div onContextMenu={event => {
          if (onMenu) return;
          event.preventDefault();
          setMenu({ x: event.clientX, y: event.clientY });
        }}>{fallback}</div>
      ) : beforeRun.length === 0 && children(network, onMenu ?? setMenu, origins.length > 0)}
      {menu && (
        <ContextPopup point={menu} className="msg-ctx-menu" close={() => setMenu(null)}>
          <button type="button" className="ctx-item view-control" onClick={() => {
            setMenu(null);
            setActivity(true);
          }}>
            {t("Network activity")}
          </button>
        </ContextPopup>
      )}
      {activity && (
        <NetworkActivity
          isolateSockets={isolateSockets}
          stats={network.snapshot()}
          allowed={permissions.list(true)}
          denied={permissions.list(false)}
          onStop={network.stop}
          onRevoke={() => session.revoke(true)}
          onClose={() => setActivity(false)}
        />
      )}
    </>
  );
}
