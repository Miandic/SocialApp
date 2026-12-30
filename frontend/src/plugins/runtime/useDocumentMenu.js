import { useEffect, useRef } from "react";

// Host-rendered content gets the same gestures as the sandbox. A long press
// must never also run a document, grant network permission or retry a script.
export default function useDocumentMenu(onMenu) {
  const press = useRef(null);
  const held = useRef(false);

  function cancelPress() {
    clearTimeout(press.current?.timer);
    press.current = null;
  }

  useEffect(() => cancelPress, []);

  if (!onMenu) return {};
  return {
    onPointerDown(event) {
      cancelPress();
      held.current = false;
      if (event.pointerType !== "touch" || !event.isPrimary) return;
      const { clientX: x, clientY: y } = event;
      press.current = {
        x, y,
        timer: setTimeout(() => {
          held.current = true;
          onMenu({ x, y });
        }, 500),
      };
    },
    onPointerMove({ clientX, clientY }) {
      const start = press.current;
      if (start && Math.hypot(clientX - start.x, clientY - start.y) > 10) cancelPress();
    },
    onPointerUp: cancelPress,
    onPointerCancel: cancelPress,
    onPointerLeave: cancelPress,
    onContextMenu(event) {
      event.preventDefault();
      event.stopPropagation();
      cancelPress();
      if (held.current) return;
      held.current = event.nativeEvent.pointerType === "touch";
      onMenu({ x: event.clientX, y: event.clientY });
    },
    onClickCapture(event) {
      if (!held.current || !event.detail) return;
      event.preventDefault();
      event.stopPropagation();
    },
  };
}
