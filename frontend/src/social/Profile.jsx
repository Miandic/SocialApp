import { useState } from "react";
import { users, media } from "../api.js";
import Avatar from "../shared/Avatar.jsx";
import { Text } from "../shared/Emoji.jsx";
import { useResource, useSession, useTask } from "../shared/hooks.js";
import { RecoveryModal, SecurityCard } from "../devices/Recovery.jsx";

export function Profile({ username }) {
  const { user, navigate, chat } = useSession();
  const { data: profile, error, reload } = useResource(users.profile, username || user.username);
  const follow = useTask();
  const [showKeys, setShowKeys] = useState(false);
  if (error) return <div className="error-msg">{error.message || "Failed to load profile"}</div>;
  if (!profile) return null;
  const mine = profile.id === user.id;
  const verified = chat.device?.verified;

  function toggleFollow() {
    follow.run(async () => {
      await (profile.is_following ? users.unfollow(profile.username) : users.follow(profile.username));
      reload();
    });
  }

  return (
    <div className="card profile-card">
      <div className="profile-top">
        <Avatar profile={profile} />
        <div style={{ flex: 1 }}>
          <h2>
            <Text text={profile.display_name || profile.username} />
          </h2>
          <p className="muted">@{profile.username}</p>
        </div>
        {mine ? (
          <div className="button-row">
            <button className="btn btn-sm" id="edit-profile-btn" onClick={() => navigate("profileEdit")}>
              Edit profile
            </button>
            {chat.device && !chat.device.plain && (
              <button
                className="btn btn-sm btn-outline"
                id="recovery-key-btn"
                style={{ opacity: verified ? 1 : 0.7 }}
                onClick={() => setShowKeys(true)}
                title={
                  verified
                    ? "Export or import your encryption recovery key"
                    : "Import a recovery key to restore message history"
                }
              >
                🔑 {verified ? "Recovery key" : "Restore key"}
              </button>
            )}
          </div>
        ) : (
          <button
            id="follow-btn"
            className={"btn btn-sm" + (profile.is_following ? " follow-btn-following" : "")}
            disabled={follow.busy}
            onClick={toggleFollow}
          >
            {profile.is_following ? "Unfollow" : "Follow"}
          </button>
        )}
      </div>
      {follow.error && <div className="error-msg">{follow.error}</div>}
      {profile.bio && (
        <p style={{ marginTop: 12 }}>
          <Text text={profile.bio} />
        </p>
      )}
      <div className="muted" style={{ display: "flex", gap: 20, marginTop: 12, fontSize: 14 }}>
        {["followers", "following"].map((kind) => (
          <button
            key={kind}
            id={kind + "-link"}
            className="follow-count view-control"
            onClick={() => navigate(kind, { username: profile.username })}
          >
            <strong>{profile[kind + "_count"]}</strong> {kind}
          </button>
        ))}
      </div>
      {showKeys && <RecoveryModal close={() => setShowKeys(false)} />}
    </div>
  );
}

export function EditProfile() {
  const { user, chat } = useSession();
  const { data, error } = useResource(users.profile, user.username);
  if (error) return <div className="error-msg">Failed to load profile</div>;
  if (!data) return null;
  return (
    <div style={{ maxWidth: 500, display: "flex", flexDirection: "column", gap: 16 }}>
      <ProfileForm profile={data} />
      {chat.device && !chat.device.plain && <SecurityCard />}
    </div>
  );
}

function ProfileForm({ profile }) {
  const { navigate, toast } = useSession();
  const [avatar, setAvatar] = useState(profile.avatar_url);
  const { busy, error, run } = useTask();

  function upload(event) {
    const file = event.target.files[0];
    if (file)
      run(async () => {
        const [uploaded] = await media.upload([file]);
        setAvatar(uploaded.url);
      }, "Upload failed");
  }

  function submit(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    run(async () => {
      await users.updateProfile({
        display_name: data.get("display_name") || null,
        bio: data.get("bio") || null,
        avatar_url: avatar || null,
      });
      if (form.isConnected) {
        toast("Profile updated");
        navigate("profile");
      }
    }, "Save failed");
  }

  return (
    <div className="card">
      <h2 style={{ marginBottom: 16 }}>Edit profile</h2>
      <form id="edit-form" onSubmit={submit}>
        <div className="form-group">
          <label htmlFor="avatar-input">Avatar</label>
          <div style={{ display: "flex", gap: 12, alignItems: "center" }}>
            <div id="avatar-preview">
              <Avatar profile={{ ...profile, avatar_url: avatar }} />
            </div>
            <label className="btn btn-outline btn-sm" style={{ cursor: "pointer", margin: 0 }}>
              Upload
              <input
                id="avatar-input"
                type="file"
                hidden
                accept="image/*"
                disabled={busy}
                onChange={upload}
              />
            </label>
          </div>
        </div>
        <div className="form-group">
          <label htmlFor="display-name">Display name</label>
          <input
            id="display-name"
            name="display_name"
            maxLength={100}
            defaultValue={profile.display_name || ""}
          />
        </div>
        <div className="form-group">
          <label htmlFor="bio">Bio</label>
          <textarea id="bio" name="bio" rows={4} maxLength={500} defaultValue={profile.bio || ""} />
        </div>
        <div className="error-msg" id="edit-error">
          {error}
        </div>
        <div className="button-row" style={{ marginTop: 12 }}>
          <button className="btn" type="submit" disabled={busy}>
            Save
          </button>
          <button
            className="btn btn-outline"
            type="button"
            id="cancel-edit"
            onClick={() => navigate("profile")}
          >
            Cancel
          </button>
        </div>
      </form>
    </div>
  );
}

export function FollowList({ username, page }) {
  const { navigate } = useSession();
  const { data, error } = useResource(users[page], username);
  const profile = (name) => navigate("profile", { username: name });
  return (
    <div>
      <button className="back-link view-control" id="back-link" onClick={() => profile(username)}>
        ← Back to @{username}
      </button>
      <h2 style={{ margin: "12px 0" }}>{page === "followers" ? "Followers" : "Following"}</h2>
      <div id="users-list" className="card">
        {error ? (
          <div className="error-msg">{error.message || "Failed to load"}</div>
        ) : !data ? (
          "Loading..."
        ) : !data.length ? (
          <div className="muted">Nobody here yet.</div>
        ) : (
          data.map((user) => (
            <div
              key={user.id}
              className="user-row"
              data-user={user.username}
              onClick={() => profile(user.username)}
            >
              <Avatar small profile={user} />
              <div>
                <strong>{user.display_name || user.username}</strong>
                <div className="muted" style={{ fontSize: 13 }}>
                  @{user.username}
                </div>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
