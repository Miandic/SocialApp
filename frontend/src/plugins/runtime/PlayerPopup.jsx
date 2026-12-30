import { useLayoutEffect, useRef } from "react";
import { overlayRect, visibleArea } from "./containerLayout.js";
import "./PlayerPopup.css";

// Touch menus are modal. Hover controls must leave the speaker clickable,
// even when the frame itself already occupies the browser's top layer.
export default function PlayerPopup({
  anchor, viewport, width, height, compactHeight = height, hover = false, finish, children, ...props
}) {
  const ref = useRef(null);
  useLayoutEffect(() => {
    const popup = ref.current;
    const lifetime = new AbortController();
    const options = { signal: lifetime.signal };
    function place() {
      const area = visibleArea();
      const bounds = viewport.current.getBoundingClientRect();
      const rect = overlayRect({
        mode: "popup", anchor, width, height: area.height < 500 ? compactHeight : height,
      }, bounds, area, width);
      for (const [key, value] of Object.entries(rect)) popup.style[key] = value + "px";
    }
    place();
    if (hover) popup.showPopover();
    else {
      popup.showModal();
      popup.querySelector('[aria-pressed="true"]')?.focus({ preventScroll: true });
    }
    window.addEventListener("resize", place, options);
    window.visualViewport?.addEventListener("resize", place, options);
    window.visualViewport?.addEventListener("scroll", place, options);
    document.addEventListener("visibilitychange", () => finish(), options);
    return () => {
      lifetime.abort();
      if (hover) popup.hidePopover();
      else popup.close();
    };
  }, [anchor, viewport, width, height, compactHeight, hover, finish]);

  const Tag = hover ? "div" : "dialog";
  return (
    <Tag {...props} ref={ref} popover={hover ? "manual" : undefined}
      onCancel={() => finish()} onClick={event => {
        event.stopPropagation();
        if (!hover && event.target === event.currentTarget) finish();
      }}>
      {children}
    </Tag>
  );
}
