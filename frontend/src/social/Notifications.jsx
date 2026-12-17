import { notifications } from "../api.js";
import { useResource, useSession, useTask } from "../shared/hooks.js";

function description({ notification_type: type, data }) {
  const who = data?.username ? "@" + data.username : "Someone";
  switch (type) {
    case "follow":
      return who + " started following you";
    case "like":
      return who + " liked your post";
    case "repost":
      return who + " reposted your post";
    case "mention":
      return who + " mentioned you";
    case "message":
      return "New message from " + who;
    default:
      return type;
  }
}

export default function Notifications() {
  const { navigate, refreshBadge } = useSession();
  const { data, error, reload } = useResource(notifications.list);
  const mark = useTask();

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
        <h2>Notifications</h2>
        <button
          className="btn btn-sm btn-outline"
          id="mark-all-btn"
          disabled={mark.busy}
          onClick={() => read()}
        >
          Mark all read
        </button>
      </div>
      {mark.error && <div className="error-msg">{mark.error}</div>}
      <div className="card" id="notif-list">
        {error ? (
          <div className="error-msg">{error.message || "Failed to load"}</div>
        ) : !data ? (
          "Loading..."
        ) : !data.length ? (
          <div className="muted" style={{ textAlign: "center" }}>
            No notifications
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
              <div className="muted" style={{ fontSize: 12, marginTop: 4 }}>
                {new Date(item.created_at).toLocaleString()}
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
