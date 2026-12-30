import { useLayoutEffect, useRef, useState } from "react";
import DocumentNetwork from "./DocumentNetwork.jsx";
import { guardLoops } from "./guardLoops.js";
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

export default function DocumentFrame(props) {
  if (props.previewOnly) return <Sandbox {...props} />;
  // Published documents, preview revisions and template samples each key the
  // frame by their snapshot. React may update the title without replacing it.
  return (
    <DocumentNetwork {...props}>
      {(network, menu) => <Sandbox {...props} network={network} onMenu={menu} />}
    </DocumentNetwork>
  );
}

function Sandbox({
  source,
  network,
  title = t("Interactive message"),
  onMenu,
  onReady,
  onError,
  previewOnly,
  onHandlers,
}) {
  const [height, setHeight] = useState(42);
  const viewport = useRef(null);
  const [density, setDensity] = useState(window.devicePixelRatio);
  const scale = useFrameScale(viewport, density);
  const [error, setError] = useState("");
  const channel = useRef(null);

  const lastBeat = useRef(0);
  const watchdog = useRef(null);
  useLayoutEffect(() => {
    function resume() {
      lastBeat.current = performance.now();
    }
    document.addEventListener("visibilitychange", resume);
    return () => {
      document.removeEventListener("visibilitychange", resume);
      clearInterval(watchdog.current);
      channel.current?.close();
    };
  }, []);

  function start(event) {
    function fail(message, line, column) {
      clearInterval(watchdog.current);
      channel.current?.close();
      network?.close();
      setError(message);
      if (onError) onError({ message, line, column });
    }

    // A second load indicates navigation. Never resend private content to a new document.
    if (channel.current) {
      const message = t("Navigation from a document is blocked");
      fail(message);
      return;
    }
    const { port1, port2 } = new MessageChannel();
    channel.current = port1;
    const frame = event.currentTarget;
    let ready = false;
    lastBeat.current = performance.now();
    let windowStart = lastBeat.current;
    let events = 0;
    watchdog.current = setInterval(() => {
      const now = performance.now();
      if (!document.hidden && now - lastBeat.current > 10000) fail(t("Script time limit exceeded"));
    }, 2000);
    port1.onmessage = ({ data }) => {
      const now = performance.now();
      if (now - windowStart >= 1000) {
        windowStart = now;
        events = 0;
      }
      if (++events > 240) return fail(t("Too many document events"));
      if (data?.type === "heartbeat") {
        lastBeat.current = now;
      } else if (previewOnly && data?.type === "handlers") {
        onHandlers?.();
      } else if (network && (data?.type === "fetch" || data?.type === "abort")) {
        network.handle(data, reply => port1.postMessage(reply, reply.body ? [reply.body] : []));
      } else if (onMenu && data?.type === "contextmenu") {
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
        if (previewOnly && data.empty) return fail(t("Interactive message"));
        setDensity(window.devicePixelRatio);
        setHeight(Math.max(36, Math.min(380, data.height)));
        if (!ready) {
          ready = true;
          onReady?.();
        }
      }
    };
    const { html, css } = source;
    if (previewOnly) {
      frame.contentWindow.postMessage({ html, css, previewOnly: true }, "*", [port2]);
      return;
    }
    let js;
    try {
      js = guardLoops(source.js, t("Script time limit exceeded"));
    } catch (error) {
      port2.close();
      fail(error.message, error.loc?.line, error.loc && error.loc.column + 1);
      return;
    }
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
    if (previewOnly || !event.isTrusted || !scaled) return;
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
          inert={previewOnly}
          tabIndex={previewOnly ? -1 : undefined}
          allow={denied}
          referrerPolicy="no-referrer"
          src={frameUrl}
          onLoad={start}
          style={{ width: extent, height: extent, pointerEvents: scaled || previewOnly ? "none" : undefined }}
        />
      )}
    </div>
  );
}
