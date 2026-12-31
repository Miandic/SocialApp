import { INLINE_HEIGHT, overlayRect, popupAnchor, validSize, visibleArea } from "./containerLayout.js";

let activeLayer = null;

// The same DOM subtree enters the browser's top layer. Moving the iframe to
// a portal would reload the document, discarding playback and plugin state.
export function createContainerHost({ viewport, port, gesture, signal, onExtent, promptOpen }) {
  const layer = viewport.parentElement;
  const slot = layer.parentElement;
  const close = layer.querySelector(".plugin-layer-close");
  let inline = {};
  let content = 42;
  let overlay = null;
  let lifetime;
  let lastResize = -Infinity;
  let previous;

  function publish() {
    const mode = overlay?.mode ?? "inline";
    const { width, height } = viewport.getBoundingClientRect();
    if (previous?.mode === mode && previous.width === width && previous.height === height) return;
    previous = { mode, width, height };
    port.postMessage({ type: "containerState", ...previous });
  }

  function layout() {
    if (overlay) {
      const rect = overlayRect(overlay, slot.getBoundingClientRect(), visibleArea());
      for (const [key, value] of Object.entries(rect)) layer.style.setProperty("--frame-" + key, value + "px");
      onExtent(0);
    } else {
      const height = Math.min(INLINE_HEIGHT, Math.max(36, inline.height ?? content));
      viewport.style.height = height + "px";
      viewport.style.width = inline.width ? Math.max(80, inline.width) + "px" : "";
      onExtent(Math.max(0, content - height));
    }
    publish();
  }

  function release() {
    lifetime?.abort();
    lifetime = null;
    if (activeLayer === layer) activeLayer = null;
    if (layer.isConnected && layer.matches(":popover-open")) layer.hidePopover();
    layer.removeAttribute("popover");
    layer.removeAttribute("data-mode");
    layer.removeAttribute("role");
    slot.style.height = "";
    overlay = null;
  }

  function restore() {
    if (!overlay) return false;
    gesture.consume();
    release();
    layout();
    return true;
  }

  function open(mode, data) {
    if (!gesture.consume() || activeLayer || document.hidden || !layer.showPopover ||
        promptOpen.current || document.querySelector("dialog[open]") || !validSize(data)) return false;
    const rect = viewport.getBoundingClientRect();
    const anchor = mode === "popup" ? popupAnchor(data, rect) : null;
    if (mode === "popup" && !anchor) return false;
    if (!rect.width || !rect.height) return false;
    slot.style.height = rect.height + "px";
    activeLayer = layer;
    overlay = { mode, anchor, width: data.width, height: data.height };
    layer.setAttribute("popover", "manual");
    layer.setAttribute("role", "dialog");
    layer.dataset.mode = mode;
    try {
      layer.showPopover();
    } catch {
      release();
      return false;
    }
    lifetime = new AbortController();
    const options = { signal: lifetime.signal };
    window.addEventListener("resize", layout, options);
    window.visualViewport?.addEventListener("resize", layout, options);
    window.visualViewport?.addEventListener("scroll", layout, options);
    window.addEventListener("hashchange", restore, options);
    document.addEventListener("visibilitychange", restore, options);
    window.addEventListener("keydown", event => {
      if (event.key === "Escape" && !document.querySelector("dialog[open]")) {
        event.preventDefault();
        event.stopImmediatePropagation();
        restore();
      }
    }, { ...options, capture: true });
    layer.addEventListener("click", event => {
      if (event.target === layer || event.target === close) {
        event.stopPropagation();
        restore();
      }
    }, options);
    layer.addEventListener("wheel", event => event.preventDefault(), { ...options, passive: false });
    layout();
    return true;
  }

  const observer = new ResizeObserver(publish);
  observer.observe(viewport);
  signal.addEventListener("abort", () => {
    observer.disconnect();
    if (overlay) release();
  }, { once: true });

  return {
    measure(height) {
      if (overlay) return;
      content = Math.max(36, Math.min(100000, height));
      layout();
    },
    restore,
    request(data) {
      switch (data.operation) {
        case "popup":
        case "expanded":
          return open(data.operation, data);
        case "restore":
          return restore();
        case "resize": {
          const now = performance.now();
          if (!validSize(data) || now - lastResize < 100) return false;
          lastResize = now;
          const size = { width: data.width, height: data.height };
          if (overlay) Object.assign(overlay, size);
          else inline = size;
          layout();
          return true;
        }
        default:
          return false;
      }
    },
  };
}
