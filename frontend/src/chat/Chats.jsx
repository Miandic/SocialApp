import { t } from "../shared/i18n.js";
import { useEffect, useRef, useState } from "react";
import { messenger } from "../api.js";
import { preloadEditor } from "../plugins/editor/loadEditor.js";
import { useSession } from "../shared/hooks.js";
import { decodeMessage } from "./messages.js";
import { previewText } from "./content/parse.js";
import { Text } from "../shared/Emoji.jsx";
import NewChat from "./NewChat.jsx";
import Conversation from "./Conversation.jsx";

function conversationInfo(chat, userId) {
  if (chat.is_saved) return { ...chat, title: t("Saved Messages") };
  const other = !chat.is_group && chat.members.find((member) => member.user_id !== userId);
  const title = chat.is_group ? chat.name || t("Group Chat") : other?.display_name || other?.username || t("Chat");
  return { ...chat, title, other };
}

function useChatList(client, userId) {
  const [chats, setChats] = useState([]);
  const [status, setStatus] = useState("loading");
  const [revision, setRevision] = useState(0);
  const refresh = () => setRevision((n) => n + 1);
  const loaded = useRef(new Set());

  useEffect(() => {
    if (!client) return;
    let active = true;
    const { id, historyId } = client.device;
    const updates = [];

    function update(id, change) {
      const apply = (list) => list.map((chat) => (chat.id === id ? change(chat) : chat));
      if (loading) updates.push(apply);
      setChats(apply);
    }

    let loading = true;
    async function read() {
      const list = await messenger.listChats(historyId || id);
      const conversations = await Promise.all(
        list.map(async (chat) => ({
          ...conversationInfo(chat, userId),
          last_message: chat.last_message && (await decodeMessage(chat.last_message, client.keys)),
        })),
      );
      if (!active) return;
      loaded.current = new Set(list.map((chat) => chat.id));
      loading = false;
      setChats(updates.reduce((result, apply) => apply(result), conversations));
      setStatus("ready");
    }

    read().catch(() => {
      loading = false;
      if (active) setStatus("error");
    });
    const unsubscribe = client.subscribe((event) => {
      const id = event.chat_id;
      if (event.type === "message_deleted" || event.type === "reconnected") refresh();
      if (event.type === "messages_read" && event.user_id === userId) {
        update(id, (chat) => ({ ...chat, unread_count: 0 }));
      }
      if (event.type !== "new_message") return;
      if (!loaded.current.has(id)) return refresh();
      update(id, (chat) => {
        if (chat.last_message?.id === event.id) return chat;
        return {
          ...chat,
          last_message: event,
          unread_count: chat.unread_count + Number(event.sender_id !== userId),
        };
      });
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [client, userId, revision]);

  return { chats, status, refresh };
}

function ChatItem({ chat, active, select }) {
  const last = chat.last_message;
  const count = active ? 0 : chat.unread_count;
  const preview = last
    ? (chat.is_saved ? "" : last.sender_username + ": ") + previewText(last.content, last.message_type, chat.id)
    : chat.is_saved
      ? t("Notes and plugins")
      : t("No messages yet");
  return (
    <div
      className={"chat-item" + (active ? " chat-item-active" : "")}
      data-chat-id={chat.id}
      data-saved={chat.is_saved || undefined}
      onClick={select}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === "Enter") select();
      }}
    >
      <div className="chat-item-row">
        <div className="chat-name">
          {chat.is_saved && <span className="saved-mark" aria-hidden="true" />}
          <Text text={chat.title} />
        </div>
        <span className={"unread-badge" + (count ? " visible" : "")}>{count > 99 ? "99+" : count}</span>
      </div>
      <div className="chat-preview">
        <Text text={preview} />
      </div>
    </div>
  );
}

export default function Chats({ chatId }) {
  useEffect(() => {
    preloadEditor();
  }, []);
  const { chat, user } = useSession();
  const { chats, status, refresh } = useChatList(chat.client, user.id);
  const [creating, setCreating] = useState(false);
  const [selected, setSelected] = useState({ id: chatId, key: 0 });
  // Keep the open conversation stable while the sidebar refreshes its previews.
  // Replacing its member list would restart history loading and interrupt typing.
  const conversation = selected.initial ?? chats.find((item) => item.id === selected.id);
  const failed = chat.error || status === "error";

  function select(item) {
    if (item.id === selected.id) return;
    setSelected((previous) => ({ id: item.id, initial: item, key: previous.key + 1 }));
  }

  return (
    <div className="chat-layout" data-open={!!conversation && !!chat.client}>
      <div className="chat-sidebar">
        <div className="chat-sidebar-header">
          <h3>{t("Chats")}</h3>
          <button
            className="btn btn-sm"
            id="new-chat-btn"
            disabled={!chat.client}
            onClick={() => setCreating(true)}
          >
            {t("+ New")}
          </button>
        </div>
        <div id="chat-list" className="chat-list">
          {failed ? (
            <div className="chat-status">
              <p role="status">{chat.error ? t("Couldn’t finish chat setup.") : t("Failed to load chats.")}</p>
              <button className="btn btn-sm btn-outline" onClick={chat.error ? chat.restart : refresh}>
                {t("Retry")}
              </button>
            </div>
          ) : status === "loading" ? (
            <p className="chat-status" role="status">
              {t("Loading chats…")}
            </p>
          ) : chats.length ? (
            chats.map((item) => (
              <ChatItem
                key={item.id}
                chat={item}
                active={item.id === selected.id}
                select={() => select(item)}
              />
            ))
          ) : (
            <div className="chat-status" style={{ textAlign: "center", fontSize: 14 }}>
              {t("No chats yet.")}
              <br />
              {t("Click \"+ New\" to start a conversation.")}
            </div>
          )}
        </div>
      </div>
      <div className="chat-main" id="chat-main">
        {conversation && chat.client ? (
          <Conversation
            key={selected.key}
            chat={conversation}
            client={chat.client}
            back={() => setSelected({ key: selected.key + 1 })}
            revision={chat.historyRevision}
          />
        ) : (
          <div className="chat-empty">
            <p>{t("Select a chat or start a new conversation")}</p>
          </div>
        )}
      </div>
      {creating && (
        <NewChat
          close={() => setCreating(false)}
          start={(item) => {
            setCreating(false);
            select(conversationInfo(item, user.id));
            refresh();
          }}
        />
      )}
    </div>
  );
}
