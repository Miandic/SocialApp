import { useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { useOutsideClick } from "./hooks.js";

export default function ContextPopup({ point, close, className, children, ...props }) {
  const ref = useRef(null);
  useOutsideClick(ref, (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      point.trigger?.focus({ preventScroll: true });
    }
    close();
  });

  useLayoutEffect(() => {
    const element = ref.current;
    function place() {
      const { offsetWidth, offsetHeight } = element;
      element.style.left = Math.max(4, Math.min(point.x, innerWidth - offsetWidth - 4)) + "px";
      element.style.top = Math.max(4, Math.min(point.y, innerHeight - offsetHeight - 4)) + "px";
    }
    place();
    element.focus({ preventScroll: true });
    // The menu can grow after fetching versions or expanding a confirmation.
    const observer = new ResizeObserver(place);
    observer.observe(element);
    window.addEventListener("resize", place);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
    };
  }, [point]);

  return createPortal(
    <div {...props} className={"context-popup " + className} ref={ref} tabIndex={-1}>
      {children}
    </div>,
    document.body,
  );
}
