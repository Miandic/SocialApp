import { useEffect, useLayoutEffect, useEffectEvent, useSyncExternalStore } from "react";

const phone = window.matchMedia("(max-width: 700px), (max-width: 959px) and (max-height: 640px)");

function subscribeToLayout(listener) {
  phone.addEventListener("change", listener);
  return () => phone.removeEventListener("change", listener);
}

export function usePhoneLayout() {
  return useSyncExternalStore(subscribeToLayout, () => phone.matches);
}

// The virtual keyboard can shrink and pan the visual viewport without resizing the page.
export function useComposerViewport() {
  useLayoutEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    const style = document.documentElement.style;
    function resize() {
      style.setProperty("--visible-height", viewport.height + "px");
      style.setProperty("--visible-top", viewport.offsetTop + "px");
    }
    resize();
    viewport.addEventListener("resize", resize);
    viewport.addEventListener("scroll", resize);
    return () => {
      viewport.removeEventListener("resize", resize);
      viewport.removeEventListener("scroll", resize);
      style.removeProperty("--visible-height");
      style.removeProperty("--visible-top");
    };
  }, []);
}

// A sticker editor can take over the hidden composer's history entry and
// hand it back during the same commit, without an asynchronous history.back().
let owner = null;
export function useEditorBack(dismiss, mode = "phone") {
  const back = useEffectEvent(dismiss);
  useEffect(() => {
    if (!mode) return;
    function escape(event) {
      if (event.key === "Escape" && !event.defaultPrevented) back();
    }
    function pop() {
      if (back()) history.pushState({ composer: true }, "");
    }
    // A draft can move into the phone layout without remounting the editor.
    // Keep a single history entry across subsequent rotations.
    let tracking = false;
    function trackBack() {
      if (tracking || (mode === "phone" && !phone.matches)) return;
      if (!history.state?.composer) history.pushState({ composer: true }, "");
      owner = pop;
      window.addEventListener("popstate", pop);
      tracking = true;
    }
    window.addEventListener("keydown", escape);
    trackBack();
    const unsubscribe = subscribeToLayout(trackBack);
    return () => {
      unsubscribe();
      window.removeEventListener("keydown", escape);
      window.removeEventListener("popstate", pop);
      if (owner === pop) {
        owner = null;
        queueMicrotask(() => {
          if (!owner && history.state?.composer) history.back();
        });
      }
    };
  }, [mode]);
}
