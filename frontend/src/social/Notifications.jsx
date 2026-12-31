import { useCallback, useEffect } from "react";
import { t, locale } from "../shared/i18n.js";
import { notifications } from "../api.js";
import { decodeMessage } from "../chat/messages.js";
import { previewText } from "../chat/content/parse.js";
import { useResource, useSession, useTask } from "../shared/hooks.js";

async function loadNotifications(deviceId, keys) {
  const items = await notifications.list(deviceId ? `device_id=${encodeURIComponent(deviceId)}` : "");
  return Promise.all(items.map(async ({ message, ...item }) => {
    if (item.notification_type !== "message" || !message) return item;
    const { content, message_type } = await decodeMessage(message, keys);
    return { ...item, preview: previewText(content, message_type, message.chat_id) };
  }));
}

function description({ notification_type: type, data }) {
  const who = data?.username ? "@" + data.username : t("Someone");
  switch (type) {
    case "follow":
      return t("{who} started following you", { who });
    case "like":
      return t("{who} liked your post", { who });
    case "repost":
      return t("{who} reposted your post", { who });
    case "mention":
      return t("{who} mentioned you", { who });
    case "message":
      return t("New message from {who}", { who });
    default:
      return type;
  }
}

export default function Notifications() {
  const { chat, navigate, refreshBadge } = useSession();
  const load = useCallback(id => loadNotifications(id, chat.keys), [chat.keys]);
  const { data, error, reload } = useResource(load, chat.device?.id);
  const mark = useTask();

  useEffect(() => chat.client?.subscribe((event) => {
    if (event.type === "reconnected" || event.type === "message_deleted" ||
        (event.type === "new_message" && event.message_type === "interactive")) reload();
  }), [chat.client, reload]);

  function read(item) {
    mark.run(async () => {
      if (item) await notifications.markRead(item.id);
      else await notifications.markAllRead();
      refreshBadge();
      const type = item?.notification_type;
      const payload = item?.data;
      if (["like", "repost", "mention"].includes(type) && payload?.post_id)
        navigate("post", { id: payload.post_id });
      else if (type === "follow" && payload?.username) navigate("profile", { username: payload.username });
      else if (type === "message" && payload?.chat_id) navigate("chats", { chatId: payload.chat_id });
      else reload();
    });
  }

  return (
    <div>
      <div
        style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 12 }}
      >
        <h2>{t("Notifications")}</h2>
        <button
          className="btn btn-sm btn-outline"
          id="mark-all-btn"
          disabled={mark.busy}
          onClick={() => read()}
        >
          {t("Mark all read")}
        </button>
      </div>
      {mark.error && <div className="error-msg">{t(mark.error)}</div>}
      <div className="card" id="notif-list">
        {error ? (
          <div className="error-msg">{t(error.message || "Failed to load")}</div>
        ) : !data ? (
          t("Loading...")
        ) : !data.length ? (
          <div className="muted" style={{ textAlign: "center" }}>
            {t("No notifications")}
          </div>
        ) : (
          data.map((item) => (
            <div
              key={item.id}
              className={"notification-item" + (item.is_read ? "" : " notification-unread")}
              data-id={item.id}
              data-type={item.notification_type}
              onClick={() => read(item)}
            >
              <div className="notif-text">{description(item)}</div>
              {item.preview && <div style={{ overflowWrap: "anywhere" }}>{item.preview}</div>}
              <div className="muted" style={{ fontSize: 12, marginTop: 4 }}>
                {new Date(item.created_at).toLocaleString(locale)}
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
