import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useOutsideClick, useSession } from "../shared/hooks.js";
import { readPositions, useHistory } from "./useHistory.js";
import Composer from "./composer/Composer.jsx";
import MessageContent from "./content/MessageContent.jsx";
import { previewText } from "./content/parse.js";

function ContextMenu({ menu, mine, close, onDelete }) {
  const ref = useRef(null);
  const { toast } = useSession();
  useOutsideClick(ref, close);
  async function copy() {
    close();
    try {
      await navigator.clipboard.writeText(previewText(menu.message.content));
    } catch {
      toast("Unable to copy text");
    }
  }

  return createPortal(
    <div
      id="msg-ctx-menu"
      className="msg-ctx-menu"
      ref={ref}
      style={{ left: Math.min(menu.x, innerWidth - 188), top: Math.min(menu.y, innerHeight - 78) }}
    >
      <div className="ctx-item" data-action="copy" onClick={copy}>
        Copy text
      </div>
      {mine && (
        <div
          className="ctx-item ctx-danger"
          data-action="delete"
          onClick={() => {
            close();
            onDelete(menu.message.id);
          }}
        >
          Delete for everyone
        </div>
      )}
    </div>,
    document.body,
  );
}

function Message({ msg, previous, mine, status, openMenu }) {
  const { navigate } = useSession();
  const grouped =
    previous &&
    previous.sender_id === msg.sender_id &&
    Date.parse(msg.created_at) - Date.parse(previous.created_at) < 180_000;
  const time = new Date(msg.created_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  return (
    <div
      className={`message message-${mine ? "mine" : "theirs"}${grouped ? " message-grouped" : ""}`}
      data-message-id={msg.id}
      data-sender-id={msg.sender_id}
      data-created-at={msg.created_at}
      onContextMenu={(event) => {
        event.preventDefault();
        openMenu({ message: msg, x: event.clientX, y: event.clientY });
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
          <MessageContent content={msg.content} />
        </div>
        <div className="message-meta">
          <span className="message-time">{time}</span>
          {mine && <span className={"msg-status " + status} />}
        </div>
      </div>
    </div>
  );
}

export default function Conversation({ chat, client, revision }) {
  const { user, navigate, toast } = useSession();
  const [menu, setMenu] = useState(null);
  const list = useRef(null);
  const { entries, error, loading, receipts, typing } = useHistory(chat, client, revision);
  const { mine, read } = readPositions(entries, chat.members, receipts, user.id);
  const lastId = entries.at(-1)?.id;

  useLayoutEffect(() => {
    if (!loading) list.current.scrollTop = list.current.scrollHeight;
  }, [loading, lastId]);

  return (
    <>
      <div className="chat-header" id="chat-header">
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
            ({chat.members.length} members)
          </span>
        )}
      </div>
      <div className="chat-messages" id="chat-messages" ref={list}>
        {error ? (
          <div className="error-msg">{error.message || "Failed to load messages"}</div>
        ) : loading || !entries.length ? (
          <div className="muted" style={{ padding: 20, textAlign: "center" }}>
            {loading ? "Loading messages..." : "No messages yet. Say hello!"}
          </div>
        ) : (
          entries.map((msg, i) => (
            <Message
              key={msg.id}
              msg={msg}
              previous={entries[i - 1]}
              openMenu={setMenu}
              mine={msg.sender_id === user.id}
              status={i === read ? "visible read" : i === mine ? "visible" : ""}
            />
          ))
        )}
      </div>
      <div id="typing-indicator" className="typing-indicator">
        {typing}
      </div>
      <Composer disabled={loading || !!error} chat={chat} client={client} />
      {menu && (
        <ContextMenu
          menu={menu}
          close={() => setMenu(null)}
          mine={menu.message.sender_id === user.id}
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
