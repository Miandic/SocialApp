import { t } from "../../shared/i18n.js";
import { useEffect, useRef } from "react";

function initials(name) {
  const words = name.match(/[\p{L}\p{N}]+/gu);
  if (!words) return Array.from(name.trim())[0];
  const first = Array.from(words[0])[0];
  const last = words.length > 1 ? Array.from(words.at(-1))[0] : "";
  return (first + last).toUpperCase();
}

export function PluginFace({ item, children }) {
  return (
    <>
      <span aria-hidden="true">{item.icon || initials(item.name)}</span>
      <strong>{item.name}</strong>
      <small>{children ?? ((item.kind && t(item.kind)) || (item.has_draft ? t("Draft") : t("Select version")))}</small>
    </>
  );
}

export default function PluginCard({ item, open, showMenu }) {
  const press = useRef(null);
  const held = useRef(false);

  function cancelPress() {
    clearTimeout(press.current?.timer);
    press.current = null;
  }

  useEffect(() => cancelPress, []);

  function startPress(event) {
    held.current = false;
    if (event.pointerType !== "touch" || !event.isPrimary) return;
    const { clientX: x, clientY: y, currentTarget: trigger } = event;
    press.current = {
      x,
      y,
      timer: setTimeout(() => {
        held.current = true;
        showMenu({ x, y, trigger });
      }, 500),
    };
  }

  function showAtCard(trigger) {
    const { left, bottom } = trigger.getBoundingClientRect();
    showMenu({ x: left, y: bottom, trigger });
  }

  return (
    <button
      type="button"
      className="plugin-card"
      aria-label={item.name}
      aria-description={[item.kind && t(item.kind), item.version && "v" + item.version, item.has_draft && t("Draft")]
        .filter(Boolean)
        .join(", ")}
      aria-haspopup="dialog"
      title={item.username ? item.name + " (@" + item.username + ")" : item.name}
      onClick={(event) => {
        if (held.current && event.detail) return;
        if (open) open();
        else showAtCard(event.currentTarget);
      }}
      onContextMenu={(event) => {
        event.preventDefault();
        cancelPress();
        if (held.current) return;
        // Some touch browsers dispatch their own contextmenu before our timer fires.
        held.current = event.nativeEvent.pointerType === "touch";
        showMenu({ x: event.clientX, y: event.clientY, trigger: event.currentTarget });
      }}
      onKeyDown={(event) => {
        if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
          event.preventDefault();
          showAtCard(event.currentTarget);
        }
      }}
      onPointerDown={startPress}
      onPointerMove={({ clientX, clientY }) => {
        const start = press.current;
        if (start && Math.hypot(clientX - start.x, clientY - start.y) > 10) cancelPress();
      }}
      onPointerUp={cancelPress}
      onPointerCancel={cancelPress}
      onPointerLeave={cancelPress}
    >
      <PluginFace item={item} />
    </button>
  );
}
