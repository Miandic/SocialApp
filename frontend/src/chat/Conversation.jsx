import { locale, t } from "../shared/i18n.js";
import { useDraft } from "../composer/useDraft.js";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import ContextPopup from "../shared/ContextPopup.jsx";
import { readDocument } from "../plugins/document.js";
import PublishedDocument from "../plugins/runtime/PublishedDocument.jsx";
import { useSession } from "../shared/hooks.js";
import { readPositions, useHistory } from "./useHistory.js";
import Composer from "./composer/Composer.jsx";
import MessageContent from "./content/MessageContent.jsx";
import { previewText } from "./content/parse.js";

function ContextMenu({ menu, mine, close, onEdit, onDelete }) {
  const { toast } = useSession();

  function run(action) {
    close();
    action();
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(previewText(menu.message.content, menu.message.message_type));
    } catch {
      toast(t("Unable to copy text"));
    }
  }

  return (
    <ContextPopup id="msg-ctx-menu" className="msg-ctx-menu" point={menu} close={close}>
      <button type="button" className="ctx-item view-control" data-action="copy" onClick={() => run(copy)}>
        {t("Copy text")}
      </button>
      {menu.plugin && (
        <>
          <button
            type="button"
            className="ctx-item view-control"
            onClick={() => run(() => onEdit(menu.plugin.source))}
          >
            {t("Edit a copy")}
          </button>
          <button type="button" className="ctx-item view-control" onClick={() => run(menu.plugin.toggle)}>
            {menu.plugin.collapsed ? t("Show") : t("Collapse")}
          </button>
          {menu.plugin.activity && (
            <button type="button" className="ctx-item view-control" onClick={() => run(menu.plugin.activity)}>
              {t("Network activity")}
            </button>
          )}
        </>
      )}
      {mine && (
        <button
          type="button"
          className="ctx-item ctx-danger view-control"
          data-action="delete"
          onClick={() => run(() => onDelete(menu.message.id))}
        >
          {t("Delete for everyone")}
        </button>
      )}
    </ContextPopup>
  );
}

function Message({ msg, previous, mine, status, openMenu, saved }) {
  const { navigate, chat } = useSession();
  const [collapsed, setCollapsed] = useState(false);
  const activity = useRef(null);
  const interactive = msg.message_type === "interactive";
  const source = useMemo(() => (interactive ? readDocument(msg.content) : null), [interactive, msg.content]);
  const canRun = saved && mine && source;
  function showMenu(point) {
    if (!point) return openMenu(null);
    const plugin = canRun ? { source, collapsed, activity: activity.current, toggle: () => setCollapsed(value => !value) } : null;
    openMenu({ message: msg, ...point, plugin });
  }
  const grouped =
    previous &&
    previous.sender_id === msg.sender_id &&
    Date.parse(msg.created_at) - Date.parse(previous.created_at) < 180_000;
  const time = new Date(msg.created_at).toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" });
  return (
    <div
      className={`message message-${mine ? "mine" : "theirs"}${grouped ? " message-grouped" : ""}`}
      data-message-id={msg.id}
      data-interactive={interactive || undefined}
      data-sender-id={msg.sender_id}
      data-created-at={msg.created_at}
      onContextMenu={(event) => {
        event.preventDefault();
        showMenu({ x: event.clientX, y: event.clientY });
      }}
    >
      {!grouped && !mine && (
        <div
          className="message-sender user-link"
          data-user={msg.sender_username}
          onClick={() => navigate("profile", { username: msg.sender_username })}
        >
          {msg.sender_username}
        </div>
      )}
      <div className={"message-bubble " + (mine ? "bubble-mine" : "bubble-theirs")}>
        <div className="message-text">
          {msg.missingCopy ? (
            chat.device?.verified
              ? t("This device has no copy of this message.")
              : t("Confirm this device to receive encrypted messages.")
          ) : canRun && !collapsed ? (
            <PublishedDocument source={source} onMenu={showMenu} activityRef={activity}
              documentKey={`message:${msg.sender_id}:${msg.id}`} />
          ) : interactive ? (
            source?.preview || t("Interactive message unavailable")
          ) : (
            <MessageContent content={msg.content} />
          )}
        </div>
        <div className="message-meta">
          <span className="message-time">{time}</span>
          {mine && <span className={"msg-status " + status} />}
        </div>
      </div>
    </div>
  );
}

export default function Conversation({ chat, client, revision, back }) {
  const { user, navigate, toast } = useSession();
  const [menu, setMenu] = useState(null);
  const composer = useDraft(chat.id);
  const list = useRef(null);
  const { entries, error, loading, receipts, typing } = useHistory(chat, client, revision);
  const { mine, read } = readPositions(entries, chat.members, receipts, user.id);
  const lastId = entries.at(-1)?.id;

  function edit(source) {
    if (composer.draft) return toast(t("Close the current draft first"));
    const end = source.html.length;
    composer.setDraft({ source, range: { from: end, to: end } });
  }

  useLayoutEffect(() => {
    if (!loading) list.current.scrollTop = list.current.scrollHeight;
  }, [loading, lastId]);

  return (
    <>
      <div className="chat-header" id="chat-header">
        <button type="button" className="chat-back view-control" aria-label={t("Back to chats")} onClick={back}>
          <svg
            width="22"
            height="22"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M20 12H4m7-7-7 7 7 7" />
          </svg>
        </button>
        {chat.other ? (
          <strong
            className="chat-header-link"
            data-username={chat.other.username}
            onClick={() => navigate("profile", { username: chat.other.username })}
          >
            {chat.title}
          </strong>
        ) : (
          <strong>{chat.title}</strong>
        )}
        {chat.is_group && (
          <span className="muted" style={{ fontSize: 13 }}>
            {" "}
            ({t("{count} members", { count: chat.members.length })})
          </span>
        )}
      </div>
      <div className="chat-messages" id="chat-messages" ref={list}>
        {error ? (
          <div className="error-msg">{error.message || t("Failed to load messages")}</div>
        ) : !loading && !entries.length && chat.is_saved ? (
          <div className="saved-empty">
            <span className="saved-mark" aria-hidden="true" />
            <strong>{t("Personal notes and plugins")}</strong>
          </div>
        ) : loading || !entries.length ? (
          <div className="muted" style={{ padding: 20, textAlign: "center" }}>
            {loading ? t("Loading messages...") : t("No messages yet. Say hello!")}
          </div>
        ) : (
          entries.map((msg, i) => (
            <Message
              key={msg.id}
              msg={msg}
              previous={entries[i - 1]}
              openMenu={setMenu}
              saved={chat.is_saved}
              mine={msg.sender_id === user.id}
              status={i === read ? "visible read" : i === mine ? "visible" : ""}
            />
          ))
        )}
      </div>
      <div id="typing-indicator" className="typing-indicator">
        {typing}
      </div>
      <Composer disabled={loading || !!error} chat={chat} client={client} {...composer} />
      {menu && (
        <ContextMenu
          menu={menu}
          close={() => setMenu(null)}
          mine={menu.message.sender_id === user.id}
          onEdit={edit}
          onDelete={(id) => {
            try {
              client.send({ type: "delete_message", chat_id: chat.id, message_id: id });
            } catch (err) {
              toast(err.message);
            }
          }}
        />
      )}
    </>
  );
}
