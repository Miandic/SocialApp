import { createRef, useLayoutEffect, useState, useSyncExternalStore } from "react";
import { useSession } from "../shared/hooks.js";
import { t } from "../shared/i18n.js";
import { selectionIn } from "./editor.js";

// A send can finish while its conversation is closed or has already reopened.
// Keep the lock and the result with the draft, independent of the current view.
function createSlot() {
  let state = { draft: null, sending: false };
  const listeners = new Set();
  return {
    read: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    update(change) {
      state = { ...state, ...change };
      listeners.forEach((notify) => notify());
    },
    setDraft(draft) {
      this.update({ draft: draft && { ...draft, recovery: createRef() } });
    },
    clearText() {
      this.field?.replaceChildren();
      this.saved = null;
      if (this.caret) this.caret.current = null;
    },
  };
}

export function useDraft(chatId) {
  const { drafts, toast } = useSession();
  const [slot] = useState(() => drafts.get(chatId) ?? createSlot());
  useLayoutEffect(() => {
    drafts.set(chatId, slot);
  }, [drafts, chatId, slot]);
  const { draft, sending } = useSyncExternalStore(slot.subscribe, slot.read);
  function editCopy(source) {
    if (slot.read().draft || slot.read().sending) {
      toast(t("Close the current draft first"));
      return false;
    }
    const end = source.html.length;
    slot.setDraft({ source, range: { from: end, to: end } });
    return true;
  }
  return { slot, draft, sending, editCopy, setDraft: (value) => slot.setDraft(value) };
}

// Preserve the actual editable nodes (including emoji and styled text). A live
// Range collapses on removal, so remember its endpoints before moving the nodes.
export function useDraftField(slot, editor, caret) {
  useLayoutEffect(() => {
    const field = editor.current;
    slot.field = field;
    slot.caret = caret;
    const saved = slot.saved;
    if (saved) {
      field.replaceChildren(...saved.nodes);
      if (saved.selection) {
        const [start, from, end, to] = saved.selection;
        const range = document.createRange();
        range.setStart(start ?? field, from);
        range.setEnd(end ?? field, to);
        caret.current = range;
        if (!range.collapsed && !slot.read().draft) {
          const selection = window.getSelection();
          selection.removeAllRanges();
          selection.addRange(range);
        }
      }
      slot.saved = null;
    }
    return () => {
      const range = selectionIn(field) ?? caret.current;
      const selection = range && field.contains(range.commonAncestorContainer) && [
        range.startContainer === field ? null : range.startContainer, range.startOffset,
        range.endContainer === field ? null : range.endContainer, range.endOffset,
      ];
      slot.saved = { nodes: Array.from(field.childNodes), selection };
      field.replaceChildren();
      slot.field = slot.caret = null;
    };
  }, [slot, editor, caret]);
}
