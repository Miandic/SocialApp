import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { t } from "../../shared/i18n.js";
import bootstrap from "./frame.html?raw";
import runtime from "./plugin-api.js?bundle";

// A fixed data URL gives each sandbox an opaque origin without an app session.
const frameUrl = "data:text/html;charset=utf-8," + encodeURIComponent(bootstrap);
const denied = [
  "camera",
  "microphone",
  "geolocation",
  "display-capture",
  "clipboard-read",
  "clipboard-write",
  "payment",
  "fullscreen",
]
  .map((feature) => feature + " 'none'")
  .join("; ");

// In Chrome emulation an isolated frame gets the host's physical pixels,
// but converts them to CSS pixels using the emulated display density.
// Measure before mounting so plugin scripts see the correct initial width.
function useFrameScale(viewport, density) {
  const [scale, setScale] = useState(null);
  useLayoutEffect(() => {
    const element = viewport.current;
    const observer = new ResizeObserver(([entry]) => {
      const pixels = entry.devicePixelContentBoxSize?.[0]?.inlineSize;
      const expected = entry.contentRect.width * density;
      // Allow for rounding at both edges. Normal high-DPI displays need no correction.
      if (expected > 0) setScale(pixels && Math.abs(expected - pixels) > 1 ? expected / pixels : 1);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [viewport, density]);
  return scale;
}

export default function DocumentFrame({
  source,
  title = t("Interactive message"),
  onMenu,
  onReady,
  onError,
}) {
  const [height, setHeight] = useState(42);
  const viewport = useRef(null);
  const [density, setDensity] = useState(window.devicePixelRatio);
  const scale = useFrameScale(viewport, density);
  const [error, setError] = useState("");
  const channel = useRef(null);

  useEffect(() => () => channel.current?.close(), []);

  function start(event) {
    function fail(message, line, column) {
      channel.current?.close();
      if (onError) onError({ message, line, column });
      else setError(message);
    }

    // A second load indicates navigation. Never resend private content to a new document.
    if (channel.current) {
      const message = t("Navigation from a document is blocked");
      setError(message);
      fail(message);
      return;
    }
    const { port1, port2 } = new MessageChannel();
    channel.current = port1;
    const frame = event.currentTarget;
    let ready = false;
    port1.onmessage = ({ data }) => {
      if (onMenu && data?.type === "contextmenu") {
        const { x, y } = data;
        const rect = viewport.current?.getBoundingClientRect();
        if (!rect) return;
        if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0 || x > rect.width || y > rect.height)
          return;
        onMenu({ x: rect.left + x, y: rect.top + y });
      } else if (onMenu && data?.type === "dismiss") {
        onMenu(null);
      } else if (typeof data?.error === "string") {
        fail(
          data.error.slice(0, 180) || t("JavaScript error"),
          Number.isSafeInteger(data.line) && data.line > 0 ? data.line : undefined,
          Number.isSafeInteger(data.column) && data.column > 0 ? data.column : undefined,
        );
      } else if (Number.isFinite(data?.height)) {
        setDensity(window.devicePixelRatio);
        setHeight(Math.max(36, Math.min(380, data.height)));
        if (!ready) {
          ready = true;
          onReady?.();
        }
      }
    };
    const { html, css, js } = source;
    frame.contentWindow.postMessage(
      { html, css, js, runtime, menu: Boolean(onMenu), scriptError: t("JavaScript error") },
      "*",
      [port2],
    );
  }

  // With mismatched densities Chrome can route a tap to either the iframe
  // element or an incorrect (even negative) coordinate inside the sandbox.
  // Hit-test on the visible viewport only in this case. Let the browser
  // distinguish clicks from scrolling, and keep native input everywhere else.
  const scaled = scale !== null && scale !== 1;
  function forwardInput(event) {
    if (!event.isTrusted || !scaled) return;
    const { type, pointerId, pointerType, isPrimary, button, buttons, pressure, detail } = event.nativeEvent;
    const rect = viewport.current.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    if (x >= 0 && y >= 0 && x < rect.width && y < rect.height) {
      channel.current?.postMessage({ type, x, y, pointerId, pointerType, isPrimary, button, buttons, pressure, detail });
    } else if (type !== "click") {
      channel.current?.postMessage({ type: "pointercancel", pointerId, pointerType, isPrimary });
    }
  }

  if (error && onError) return null;
  if (error)
    return (
      <div role="alert" className="plugin-error">
        {error}
      </div>
    );
  const extent = scale * 100 + "%";
  return (
    <div
      className="plugin-viewport"
      ref={viewport}
      style={{ height }}
      onClick={forwardInput}
      onPointerDown={forwardInput}
      onPointerMove={forwardInput}
      onPointerCancel={forwardInput}
      onPointerUp={forwardInput}
    >
      {scale !== null && (
        <iframe
          className="plugin-frame"
          title={title}
          sandbox="allow-scripts"
          allow={denied}
          referrerPolicy="no-referrer"
          src={frameUrl}
          onLoad={start}
          style={{ width: extent, height: extent, pointerEvents: scaled ? "none" : undefined }}
        />
      )}
    </div>
  );
}
