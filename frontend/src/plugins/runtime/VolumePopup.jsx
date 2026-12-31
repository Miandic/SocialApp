import { useCallback, useEffect, useRef, useState } from "react";
import { t } from "../../shared/i18n.js";
import { popupAnchor } from "./containerLayout.js";
import PlayerPopup from "./PlayerPopup.jsx";

export function useVolumePopup(viewport, channel) {
  const [request, setRequest] = useState(null);
  const close = useCallback(() => setRequest(null), []);

  function receive(data, gesture) {
    if (data.token !== gesture.token || !Number.isSafeInteger(data.player)) return;
    const { player, event, volume, muted } = data;
    if (event === "leave") {
      setRequest(last => last?.hover && last.player === player ? { ...last, overButton: false } : last);
      return;
    }
    if (!Number.isFinite(volume) || volume < 0 || volume > 1 || typeof muted !== "boolean") return;
    if (event === "change") {
      setRequest(last => last?.player === player ? { ...last, volume, muted } : last);
      return;
    }
    const hover = event === "hover";
    // The fixed bootstrap checks trusted pointerenter. An expanded iframe
    // can receive that event before its outer viewport matches :hover.
    if (!hover && (event !== "tap" || !gesture.consume())) return;
    if (document.hidden || document.querySelector("dialog[open]")) return;
    const anchor = popupAnchor({ anchor: data.anchor, placement: "top" }, viewport.current.getBoundingClientRect());
    if (anchor) setRequest({ player, anchor, hover, overButton: hover, volume, muted });
  }

  return {
    receive, close,
    popup: request && (
      <VolumePopup key={request.player} request={request} viewport={viewport}
        port={channel.current} close={close} />
    ),
  };
}

function VolumePopup({ request, viewport, port, close }) {
  const { player, anchor, hover, overButton, volume, muted } = request;
  const slider = useRef(null);
  const percent = muted ? 0 : Math.round(volume * 100);
  useEffect(() => {
    if (!hover) return;
    const popup = slider.current.closest(".volume-popup");
    let timer;
    function keep() {
      clearTimeout(timer);
      timer = undefined;
    }
    // Allow time to cross the gap between the iframe and the host popup.
    function leave() {
      timer ??= setTimeout(close, 250);
    }
    // Native pointerleave can be skipped when crossing an iframe boundary.
    function move(event) {
      if (popup.contains(event.target)) keep();
      else if (!viewport.current?.contains(event.target)) leave();
    }
    if (!overButton && !popup.matches(":hover")) leave();
    const lifetime = new AbortController();
    const options = { signal: lifetime.signal };
    window.addEventListener("pointermove", move, { ...options, capture: true });
    popup.addEventListener("pointerenter", keep, options);
    popup.addEventListener("pointerleave", leave, options);
    return () => {
      lifetime.abort();
      keep();
    };
  }, [hover, overButton, anchor, viewport, close]);
  useEffect(() => {
    return () => port.postMessage({ type: "volumeInput", player, close: true });
  }, [port, player]);
  useEffect(() => {
    if (!slider.current.matches(":active")) slider.current.value = percent;
  }, [percent]);

  const output = <output>{percent}%</output>;
  return (
    <PlayerPopup className="volume-popup" aria-label={t("Volume")} hover={hover}
      viewport={viewport} anchor={anchor} finish={close} width={hover ? 60 : 238} height={hover ? 170 : 132}>
      {hover ? output : <div><strong>{t("Volume")}</strong>{output}</div>}
      <input type="range" min="0" max="100" ref={slider} aria-label={t("Volume")}
        aria-orientation={hover ? "vertical" : "horizontal"} defaultValue={percent}
        onInput={event => port.postMessage({ type: "volumeInput", player, volume: event.target.valueAsNumber / 100 })} />
      {!hover && <button type="button" onClick={() => port.postMessage({ type: "volumeInput", player, toggle: true })}>
        {t(muted ? "Unmute" : "Mute")}
      </button>}
    </PlayerPopup>
  );
}
