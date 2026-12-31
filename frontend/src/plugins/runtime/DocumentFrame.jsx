import { useLayoutEffect, useRef, useState } from "react";
import DocumentNetwork from "./DocumentNetwork.jsx";
import { guardLoops } from "./guardLoops.js";
import { t } from "../../shared/i18n.js";
import bootstrap from "./frame.html?raw";
import containerScript from "./frame-container.js?raw";
import playerScript from "./frame-player.js?raw";
import playerStyle from "./frame-player.css?raw";
import { createContainerHost } from "./containerHost.js";
import { createStateHost } from "./state/host.js";
import "./container.css";
import SpeedPopup from "./SpeedPopup.jsx";
import { useVolumePopup } from "./VolumePopup.jsx";
import runtime from "./plugin-api.js?bundle";
import { loadMedia, referencedMedia } from "../media/resources.js";
import { createGesture, frameFiles } from "./actions.js";
import ActionDialog, { requestAction } from "./ActionDialog.jsx";
import { useMediaGate } from "./MediaConsent.jsx";

// A fixed data URL gives each sandbox an opaque origin without an app session.
const frameUrl = "data:text/html;charset=utf-8," + encodeURIComponent(
  bootstrap.replace("/* FRAME_HELPERS */", () => containerScript + "\n" + playerScript)
    .replace("/* PLAYER_STYLE */", () => playerStyle),
);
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
  const gate = useMediaGate(props.approvedMedia ? null : props.source, props.onReady);
  if (gate) return gate;
  if (props.previewOnly) return <Sandbox {...props} />;
  // Published documents, preview revisions and template samples each key the
  // frame by their snapshot. React may update the title without replacing it.
  return (
    <DocumentNetwork {...props}>
      {(network, menu, prompting) => (
        <Sandbox {...props} network={network} onMenu={menu} prompting={prompting} />
      )}
    </DocumentNetwork>
  );
}

function Sandbox({
  source,
  documentKey,
  stateContext,
  network,
  prompting,
  title = t("Interactive message"),
  onMenu,
  onReady,
  onError,
  previewOnly,
  onHandlers,
  approvedMedia,
}) {
  const [extentBelow, setExtentBelow] = useState(0);
  const [notice, setNotice] = useState("");
  const viewport = useRef(null);
  const [density, setDensity] = useState(window.devicePixelRatio);
  const scale = useFrameScale(viewport, density);
  const [error, setError] = useState("");
  const channel = useRef(null);
  const volume = useVolumePopup(viewport, channel);
  const session = useRef(null);
  const [controls, setControls] = useState(false);
  const [action, setAction] = useState(null);
  const inert = previewOnly && !controls;
  const promptOpen = useRef(false);
  useLayoutEffect(() => {
    promptOpen.current = Boolean(prompting);
    if (prompting) {
      volume.close();
      session.current?.container.restore();
    }
  }, [prompting, volume.close]);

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
      session.current?.controller.abort();
    };
  }, []);

  function start(event) {
    function fail(message, line, column) {
      clearInterval(watchdog.current);
      channel.current?.close();
      session.current?.controller.abort();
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
    const controller = new AbortController();
    const gesture = createGesture();
    const { signal } = controller;
    let stateHost;
    const container = createContainerHost({
      viewport: viewport.current, port: port1, gesture, signal, onExtent: setExtentBelow,
      promptOpen,
    });
    session.current = { controller, gesture, container };
    let allowActions = !previewOnly;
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
      if (signal.aborted) return;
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
      } else if (previewOnly && !source.js.trim() && data?.type === "controls") {
        allowActions = true;
        setControls(true);
      } else if (allowActions && data?.type === "gesture") {
        gesture.grant(data.token);
      } else if (allowActions && data?.type === "volume" && !promptOpen.current) {
        volume.receive(data, gesture);
      } else if (allowActions && data?.type === "action" && Number.isSafeInteger(data.id)) {
        const reply = result => port1.postMessage({ type: "actionResult", id: data.id, result });
        if (data.action === "container") {
          if (data.operation !== "resize") volume.close();
          reply(container.request(data));
        } else if (!gesture.consume() || (previewOnly && data.action === "pick") ||
                   (data.action === "speed" && promptOpen.current)) {
          reply(data.action === "pick" ? null : false);
        } else {
          volume.close();
          if (data.action !== "speed") container.restore();
          requestAction(data, signal, setAction, reply, viewport.current);
        }
      } else if (!previewOnly && data?.type === "state") {
        stateHost ??= createStateHost(documentKey, stateContext, signal, reply => port1.postMessage(reply));
        stateHost.handle(data);
      } else if (network && (data?.type === "fetch" || data?.type === "abort" || data?.type === "socket")) {
        network.handle(data, reply => port1.postMessage(reply, reply.body instanceof ArrayBuffer ? [reply.body] : []));
      } else if (onMenu && data?.type === "contextmenu") {
        if (container.restore()) return;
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
        container.measure(data.height);
        if (!ready) {
          ready = true;
          onReady?.();
        }
      }
    };
    const { html, css } = source;
    let js, entries;
    try {
      entries = referencedMedia(source);
      if (!previewOnly) js = guardLoops(source.js, t("Script time limit exceeded"));
    } catch (error) {
      port2.close();
      fail(error.message, error.loc?.line, error.loc && error.loc.column + 1);
      return;
    }
    // Transfer the port to this exact frame before waiting for asynchronous loads.
    frame.contentWindow.postMessage({ token: gesture.token, menu: Boolean(onMenu) }, "*", [port2]);
    const cached = approvedMedia?.current;
    if (entries.length && !cached) setNotice(t("Loading…"));
    const delivery = cached ? Promise.resolve(cached) : frameFiles(entries, loadMedia, signal);
    delivery.then(files => {
      if (signal.aborted) return;
      const missing = files.some(file => !file.blob);
      if (approvedMedia && !missing) approvedMedia.current = files;
      setNotice(missing ? t("File unavailable") : "");
      port1.postMessage({
        type: "render", html, css, files, previewOnly, staticDocument: !source.js.trim(),
        labels: Object.fromEntries(["Play", "Pause", "Mute", "Unmute", "Seek", "Playback speed",
          "Expand", "Previous", "Next", "Playback failed"].map(key => [key, t(key)])),
        js, runtime: previewOnly ? undefined : runtime, scriptError: t("JavaScript error"),
      });
    }).catch(() => {
      if (!signal.aborted) fail(t("File unavailable"));
    });
  }

  // With mismatched densities Chrome can route a tap to either the iframe
  // element or an incorrect (even negative) coordinate inside the sandbox.
  // Hit-test on the visible viewport only in this case. Let the browser
  // distinguish clicks from scrolling, and keep native input everywhere else.
  const scaled = scale !== null && scale !== 1;
  function forwardInput(event) {
    if (inert || !event.isTrusted || !scaled || event.target !== event.currentTarget) return;
    const { type, pointerId, pointerType, isPrimary, button, buttons, pressure, detail } = event.nativeEvent;
    const rect = viewport.current.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    if (x >= 0 && y >= 0 && x < rect.width && y < rect.height) {
      if (type === "click" && session.current) {
        const { gesture } = session.current;
        gesture.grant(gesture.token);
      }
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
  const scroll = scaled && !inert && extentBelow > 0;
  return (
    <>
      {notice && <div role="status">{notice}</div>}
      <div className="plugin-slot">
        <div className="plugin-layer" aria-label={title}>
          <div
            className="plugin-viewport"
            ref={viewport}
            style={{ overflowY: scroll ? "auto" : undefined,
              touchAction: scaled && !inert ? "pan-y pinch-zoom" : undefined }}
            onScroll={event => {
              if (scroll) channel.current?.postMessage({ type: "scroll", top: event.currentTarget.scrollTop });
            }}
            onClick={forwardInput}
            onPointerDown={forwardInput}
            onPointerMove={forwardInput}
            onPointerCancel={forwardInput}
            onPointerUp={forwardInput}
          >
            <div style={{ position: "sticky", top: 0, height: "100%", overflow: "clip",
              pointerEvents: scaled || inert ? "none" : undefined }}>
              {scale !== null && (
                <iframe
                  className="plugin-frame"
                  title={title}
                  sandbox="allow-scripts"
                  inert={inert}
                  tabIndex={inert ? -1 : undefined}
                  allow={denied}
                  referrerPolicy="no-referrer"
                  src={frameUrl}
                  onLoad={start}
                  style={{ width: extent, height: extent, pointerEvents: scaled || inert ? "none" : undefined }}
                />
              )}
            </div>
            {scroll && <div aria-hidden style={{ height: extentBelow, pointerEvents: "none" }} />}
          </div>
          <button type="button" className="plugin-layer-close" aria-label={t("Close")}>×</button>
        </div>
      </div>
      {action?.action === "speed" ? (
        <SpeedPopup request={action} viewport={viewport} />
      ) : action ? <ActionDialog request={action} /> : volume.popup}
    </>
  );
}
