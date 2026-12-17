import { useState } from "react";
import { createPortal } from "react-dom";
import { messenger, users } from "../api.js";
import { useSession, useTask } from "../shared/hooks.js";

export default function NewChat({ start, close }) {
  const { user } = useSession();
  const [group, setGroup] = useState(false);
  const [members, setMembers] = useState([]);
  const [name, setName] = useState("");
  const [username, setUsername] = useState("");
  const { busy, run, error, setError } = useTask();

  async function lookup() {
    if (!username.trim()) throw new Error("Enter a username");
    const profile = await users.profile(encodeURIComponent(username.trim()));
    if (profile.id === user.id)
      throw new Error(group ? "You're already in the group" : "You can't chat with yourself");
    if (group && members.some((m) => m.id === profile.id)) throw new Error("Already added");
    return profile;
  }

  function add() {
    run(async () => {
      const profile = await lookup();
      setMembers((prev) => [...prev, profile]);
      setUsername("");
    }, "User not found");
  }

  function submit(event) {
    event.preventDefault();
    const form = event.currentTarget;
    run(async () => {
      if (group && !name.trim()) throw new Error("Group name required");
      if (group && !members.length) throw new Error("Add at least one member");
      const ids = group ? members.map((member) => member.id) : [(await lookup()).id];
      if (!form.isConnected) return;
      const chat = await messenger.createChat({
        member_ids: ids,
        is_group: group,
        name: group ? name.trim() : undefined,
      });
      if (form.isConnected) start(chat);
    }, "Failed to create chat");
  }

  return createPortal(
    <div className="new-chat-dialog" role="dialog" aria-modal="true" aria-label="New Chat">
      <div className="new-chat-overlay" id="dialog-overlay" onClick={close} />
      <form className="new-chat-content" onSubmit={submit}>
        <h3>New Chat</h3>
        <div className="tab-row">
          {["Direct", "Group"].map((label) => {
            const isGroup = label === "Group";
            return (
              <button
                key={label}
                type="button"
                className={"tab-btn" + (group === isGroup ? " tab-active" : "")}
                disabled={busy}
                onClick={() => {
                  setGroup(isGroup);
                  setUsername("");
                  setError("");
                }}
              >
                {label}
              </button>
            );
          })}
        </div>
        {group && (
          <div className="form-group">
            <label htmlFor="group-name">Group name</label>
            <input
              id="group-name"
              placeholder="e.g. Weekend crew"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </div>
        )}
        <div className="form-group">
          <label htmlFor={group ? "group-member-input" : "new-chat-username"}>
            {group ? "Add member" : "Username"}
          </label>
          <div style={{ display: "flex", gap: 6 }}>
            <input
              id={group ? "group-member-input" : "new-chat-username"}
              autoFocus
              placeholder={group ? "username" : "Enter username to chat with"}
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              onKeyDown={(e) => {
                if (group && e.key === "Enter") {
                  e.preventDefault();
                  add();
                }
              }}
            />
            {group && (
              <button className="btn btn-sm" type="button" id="add-member-btn" disabled={busy} onClick={add}>
                Add
              </button>
            )}
          </div>
          {group && (
            <div id="group-members" className="chip-row" style={{ marginTop: 10 }}>
              {members.map((m) => (
                <span className="user-chip" key={m.id}>
                  @{m.username}
                  <span
                    className="chip-x"
                    onClick={() => setMembers(members.filter((item) => item.id !== m.id))}
                  >
                    ×
                  </span>
                </span>
              ))}
            </div>
          )}
        </div>
        <div className="error-msg" id="new-chat-error" role="alert">
          {error}
        </div>
        <div className="button-row" style={{ marginTop: 12 }}>
          <button className="btn" id="start-chat-btn" type="submit" disabled={busy}>
            Start
          </button>
          <button className="btn btn-outline" id="cancel-chat-btn" type="button" onClick={close}>
            Cancel
          </button>
        </div>
      </form>
    </div>,
    document.body,
  );
}
