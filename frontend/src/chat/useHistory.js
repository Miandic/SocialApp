import { t } from "../shared/i18n.js";
import { useEffect, useReducer, useState } from "react";
import { mergeMessages } from "./messages.js";

function initial() {
  return { entries: [], removed: new Set(), receipts: {}, loading: true };
}

function reducer(state, event) {
  switch (event.type) {
    case "loading":
      // Only merge events received during this GET. Reusing the previous snapshot
      // can bring back messages deleted while this device was offline.
      return initial();
    case "loaded":
      return {
        ...state,
        loading: false,
        removed: new Set(),
        entries: mergeMessages(event.entries, state.entries, state.removed),
      };
    case "failed":
      return { ...state, loading: false, error: event.error };
    case "new_message":
      return { ...state, entries: mergeMessages(state.entries, [event]) };
    case "message_deleted":
      return {
        ...state,
        entries: state.entries.filter((msg) => msg.id !== event.message_id),
        removed: state.loading ? new Set(state.removed).add(event.message_id) : state.removed,
      };
    case "messages_read":
      return { ...state, receipts: { ...state.receipts, [event.user_id]: event } };
    default:
      return state;
  }
}

export function readPositions(entries, members, receipts, userId) {
  let through = -1;
  for (const member of members) {
    if (member.user_id === userId) continue;
    const reader = receipts[member.user_id] ?? member;
    if (!reader.last_read_at) continue;
    const index = entries.findIndex((entry) => entry.id === reader.last_read_message_id);
    const read =
      index >= 0
        ? index
        : entries.findLastIndex((entry) => Date.parse(entry.created_at) <= Date.parse(reader.last_read_at));
    through = Math.max(through, read);
  }
  const mine = entries.findLastIndex((entry) => entry.sender_id === userId);
  const read = entries.findLastIndex((entry, index) => entry.sender_id === userId && index <= through);
  return { mine, read };
}

export function useHistory(chat, client, revision) {
  const [state, dispatch] = useReducer(reducer, null, initial);
  const [typing, setTyping] = useState("");
  const { id, members } = chat;

  useEffect(() => {
    let active = true;
    let timer;
    setTyping("");
    const unsubscribe = client.subscribe((event) => {
      if (event.chat_id !== id) return;
      if (event.type === "typing") {
        setTyping(t("{name} is typing...", { name: event.username }));
        clearTimeout(timer);
        timer = setTimeout(() => setTyping(""), 2000);
      } else {
        dispatch(event);
      }
    });

    dispatch({ type: "loading" });
    client.history({ id, members }).then(
      (entries) => {
        if (active) dispatch({ type: "loaded", entries });
      },
      (error) => {
        if (active) dispatch({ type: "failed", error });
      },
    );
    return () => {
      active = false;
      unsubscribe();
      clearTimeout(timer);
    };
  }, [id, members, client, revision]);

  const lastId = state.entries.at(-1)?.id;
  useEffect(() => {
    if (!lastId || state.loading || state.error) return;
    client.send({ type: "mark_read", chat_id: id, message_id: lastId });
  }, [client, id, lastId, state.loading, state.error]);

  return { ...state, typing };
}
