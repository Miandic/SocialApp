import { useImperativeHandle, useLayoutEffect, useReducer, useState } from "react";
import ContextPopup from "../../shared/ContextPopup.jsx";
import { t } from "../../shared/i18n.js";
import { createNetwork } from "./network/index.js";
import { createPermissions, declaredOrigins, permissionKey } from "./permissions.js";
import { NetworkActivity, NetworkPrompt } from "./NetworkPanels.jsx";

// One instance per immutable snapshot. The editor never inherits a published grant.
export default function DocumentNetwork({ documentKey, source, onReady, onMenu, activityRef, onError, children, fallback }) {
  const [, update] = useReducer(value => value + 1, 0);
  const [session, setSession] = useState(null);
  const [error, setError] = useState("");
  const [menu, setMenu] = useState(null);
  const [activity, setActivity] = useState(false);
  const [started, setStarted] = useState(false);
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
      const permissions = createPermissions(key, origins, notify);
      network = createNetwork({ key: documentKey ?? "preview", authorize: permissions.authorize, onChange: notify });
      function revoke(clearSaved) {
        network.stop();
        permissions.revoke(clearSaved);
        setStarted(true);
      }
      if (key) {
        window.addEventListener("storage", event => {
          if ((event.key === key || event.key === null) && event.newValue === null) revoke(false);
        }, { signal: lifetime.signal });
      }
      setSession({ network, permissions, canRemember: !!key, revoke });
      if (!permissions.beforeRun.length) setStarted(true);
      // The editor hides a pending preview until it can display a frame or a prompt.
      else onReady?.();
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
  const { network, permissions, canRemember } = session;
  const next = permissions.next();
  const origins = started ? (next ? [next] : []) : permissions.beforeRun;

  return (
    <>
      {origins.length > 0 && (
        <NetworkPrompt
          key={JSON.stringify(origins)}
          origins={origins}
          onMenu={onMenu}
          canRemember={canRemember}
          onDecision={(allowed, remember) => {
            permissions.decide(origins, allowed, remember);
            setStarted(true);
          }}
        />
      )}
      {fallback ? (
        <div onContextMenu={event => {
          if (onMenu) return;
          event.preventDefault();
          setMenu({ x: event.clientX, y: event.clientY });
        }}>{fallback}</div>
      ) : started && children(network, onMenu ?? setMenu, origins.length > 0)}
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
