import { useCallback, useState } from "react";

const unsaved = new WeakMap();

function readPanel(key, drafts) {
  if (unsaved.has(drafts)) return unsaved.get(drafts);
  try {
    const saved = JSON.parse(localStorage.getItem(key));
    if (typeof saved?.open === "boolean" && ["Emoji", "Plugins"].includes(saved.tab)) return saved;
  } catch {
    // Missing storage access or malformed JSON.
  }
  return { open: false, tab: "Plugins" };
}

export default function useLibraryPanel(userId, drafts) {
  const key = "diffract:editor-panel:v1:" + userId;
  const [panel, setPanel] = useState(() => readPanel(key, drafts));

  const choose = useCallback((open, tab) => {
    const next = { open, tab };
    setPanel(next);
    try {
      localStorage.setItem(key, JSON.stringify(next));
      unsaved.delete(drafts);
    } catch {
      // Share the choice across composers for this session even if writes fail.
      unsaved.set(drafts, next);
    }
  }, [key, drafts]);

  const selectTab = useCallback((tab) => choose(true, tab), [choose]);
  // Preview, clear and insertion hide the panel only for this editor.
  function hide() {
    setPanel({ ...panel, open: false });
  }
  return { ...panel, selectTab, hide, toggle: () => choose(!panel.open, panel.tab) };
}
