import { t, locale, language, setLanguage } from "../shared/i18n.js";
import { useState } from "react";
import { users, media, plugins } from "../api.js";
import QuickInputSetting from "../composer/QuickInputSetting.jsx";
import { pluginUrl, profileUrl } from "../shared/links.js";
import { PluginFace } from "../plugins/editor/PluginCard.jsx";
import { Feed } from "./Posts.jsx";
import Avatar from "../shared/Avatar.jsx";
import { Text } from "../shared/Emoji.jsx";
import { useResource, useSession, useTask } from "../shared/hooks.js";
import { RecoveryModal, SecurityCard } from "../devices/Recovery.jsx";

export function Profile({ username, section = "posts" }) {
  const [tab, setTab] = useState(section);
  const { user } = useSession();
  const author = username || user.username;
  const { data: profile, error, reload } = useResource(users.profile, author);
  if (error) return <div className="error-msg" role="alert">{t(error.message)}</div>;
  if (!profile) return <p role="status">{t("Loading…")}</p>;
  return (
    <>
      <ProfileHeader profile={profile} reload={reload} />
      <div className="profile-tabs" role="tablist" aria-label={t("Profile")}>
        <button type="button" role="tab" aria-selected={tab === "posts"} onClick={() => setTab("posts")}>
          {t("Posts")}
        </button>
        <button type="button" role="tab" aria-selected={tab === "plugins"} onClick={() => setTab("plugins")}>
          {t("Plugins")}
        </button>
      </div>
      <section role="tabpanel" aria-label={tab === "posts" ? t("Posts") : t("Plugins")}>
        {tab === "posts" ? <Feed username={author} /> : <ProfilePlugins username={author} />}
      </section>
    </>
  );
}

function ProfilePlugins({ username }) {
  const { data, error, reload } = useResource(plugins.byAuthor, username);
  if (error) return (
    <p role="alert" className="error-msg">
      {t(error.message)} <button className="view-control" onClick={reload}>{t("Retry")}</button>
    </p>
  );
  if (!data) return <p role="status">{t("Loading…")}</p>;
  if (!data.length) return <p className="muted">{t("No plugins yet")}</p>;
  return (
    <div className="plugin-grid profile-plugins">
      {data.map((plugin) => (
        <a
          key={plugin.id}
          className="plugin-card"
          href={pluginUrl(plugin.id)}
          aria-label={plugin.name}
          title={plugin.name}
        >
          <PluginFace item={plugin}>
            v{plugin.version}
            <b data-liked={plugin.is_liked}>{plugin.is_liked ? "♥" : "♡"} {plugin.like_count}</b>
          </PluginFace>
        </a>
      ))}
    </div>
  );
}

function ProfileHeader({ profile, reload }) {
  const { user, navigate, chat, toast, trust } = useSession();
  const copy = useTask();
  const follow = useTask();
  const [showKeys, setShowKeys] = useState(false);
  const mine = profile.id === user.id;
  const trusted = trust.isTrusted(profile.id);
  const verified = chat.device?.verified;

  function copyLink() {
    copy.run(async () => {
      await navigator.clipboard.writeText(profileUrl(profile.username));
      toast(t("Profile link copied"));
    });
  }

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
          <div className="profile-handle muted">
            @{profile.username}
            <button
              type="button"
              className="view-control"
              aria-label={t("Copy profile link")}
              title={t("Copy profile link")}
              disabled={copy.busy}
              onClick={copyLink}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                <path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-2 2M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l2-2" />
              </svg>
            </button>
          </div>
        </div>
        {mine ? (
          <div className="button-row">
            <button className="btn btn-sm" id="edit-profile-btn" onClick={() => navigate("profileEdit")}>
              {t("Edit profile")}
            </button>
            {chat.device && !chat.device.plain && (
              <button
                className="btn btn-sm btn-outline"
                id="recovery-key-btn"
                style={{ opacity: verified ? 1 : 0.7 }}
                onClick={() => setShowKeys(true)}
                title={
                  verified
                    ? t("Export or import your encryption recovery key")
                    : t("Import a recovery key to restore message history")
                }
              >
                🔑 {verified ? t("Recovery key") : t("Restore key")}
              </button>
            )}
          </div>
        ) : (
          <div className="button-row">
            <button
              id="follow-btn"
              className={"btn btn-sm" + (profile.is_following ? " follow-btn-following" : "")}
              disabled={follow.busy}
              onClick={toggleFollow}
            >
              {profile.is_following ? t("Unfollow") : t("Follow")}
            </button>
            <button
              id="trust-btn"
              className={"btn btn-sm" + (trusted ? " follow-btn-following" : "")}
              disabled={trust.busy}
              title={trusted ? undefined : t("Allow this author’s JavaScript to run in Trusted authors mode.")}
              onClick={() => trust.setAuthor(profile.id, !trusted)}
            >
              {trusted ? t("Revoke trust") : t("Trust author")}
            </button>
          </div>
        )}
      </div>
      {follow.error && <div className="error-msg">{t(follow.error)}</div>}
      {!mine && trust.failed && <TrustError />}
      {copy.error && <div className="error-msg" role="alert">{t(copy.error)}</div>}
      {profile.bio && (
        <p style={{ marginTop: 12 }}>
          <Text text={profile.bio} />
        </p>
      )}
      <div className="muted" style={{ display: "flex", gap: 20, marginTop: 12, fontSize: 14 }}>
        {["followers", "following"].map((kind) => {
          const label = kind === "followers" ? t("{count} followers") : t("{count} following");
          const [before, after] = label.split("{count}");
          return (
            <button
              key={kind}
              id={kind + "-link"}
              className="follow-count view-control"
              onClick={() => navigate(kind, { username: profile.username })}
            >
              {before}<strong>{profile[kind + "_count"].toLocaleString(locale)}</strong>{after}
            </button>
          );
        })}
      </div>
      {mine && <ProfileSettings />}
      {showKeys && <RecoveryModal close={() => setShowKeys(false)} />}
    </div>
  );
}

function ProfileSettings() {
  const [open, setOpen] = useState(false);
  return (
    <details className="profile-settings" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>{t("Settings")}</summary>
      {open && (
        <>
          <div className="form-group">
            <label htmlFor="language">{t("Language")}</label>
            <select id="language" value={language} onChange={(event) => setLanguage(event.target.value)}>
              <option value="auto">{t("Automatic")}</option>
              <option value="ru" lang="ru">Русский</option>
              <option value="en" lang="en">English</option>
            </select>
          </div>
          <QuickInputSetting />
          <TrustSettings />
        </>
      )}
    </details>
  );
}

function TrustError() {
  const { trust } = useSession();
  return (
    <p role="alert" className="error-msg">
      {t("Couldn’t load trust settings.")}{" "}
      <button className="view-control" onClick={trust.refresh}>{t("Retry")}</button>
    </p>
  );
}

function TrustSettings() {
  const { trust } = useSession();
  return (
    <section className="form-group">
      <strong>{t("Auto-run JavaScript from other authors")}</strong>
      <p className="muted">{t("Network access requires separate permission on each device.")}</p>
      {trust.failed && <TrustError />}
      {["messages", "posts"].map((kind) => (
        <div key={kind} className="form-group">
          <label htmlFor={`trust-${kind}`}>{kind === "messages" ? t("Direct messages") : t("Posts")}</label>
          <select
            id={`trust-${kind}`}
            value={trust.settings?.[kind] ?? ""}
            disabled={trust.busy}
            onChange={(event) => trust.setMode(kind, event.target.value)}
          >
            {!trust.settings && <option value="">—</option>}
            <option value="all">{t("Everyone")}</option>
            <option value="trusted">{t("Trusted authors")}</option>
            <option value="none">{t("No one")}</option>
          </select>
        </div>
      ))}
    </section>
  );
}

export function EditProfile() {
  const { user, chat } = useSession();
  const { data, error } = useResource(users.profile, user.username);
  if (error) return <div className="error-msg">{t("Failed to load profile")}</div>;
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
      }, t("Upload failed"));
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
        toast(t("Profile updated"));
        navigate("profile");
      }
    }, t("Save failed"));
  }

  return (
    <div className="card">
      <h2 style={{ marginBottom: 16 }}>{t("Edit profile")}</h2>
      <form id="edit-form" onSubmit={submit}>
        <div className="form-group">
          <label htmlFor="avatar-input">{t("Avatar")}</label>
          <div style={{ display: "flex", gap: 12, alignItems: "center" }}>
            <div id="avatar-preview">
              <Avatar profile={{ ...profile, avatar_url: avatar }} />
            </div>
            <label className="btn btn-outline btn-sm" style={{ cursor: "pointer", margin: 0 }}>
              {t("Upload")}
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
          <label htmlFor="display-name">{t("Display name")}</label>
          <input
            id="display-name"
            name="display_name"
            maxLength={100}
            defaultValue={profile.display_name || ""}
          />
        </div>
        <div className="form-group">
          <label htmlFor="bio">{t("Bio")}</label>
          <textarea id="bio" name="bio" rows={4} maxLength={500} defaultValue={profile.bio || ""} />
        </div>
        <div className="error-msg" id="edit-error">
          {t(error)}
        </div>
        <div className="button-row" style={{ marginTop: 12 }}>
          <button className="btn" type="submit" disabled={busy}>
            {t("Save")}
          </button>
          <button
            className="btn btn-outline"
            type="button"
            id="cancel-edit"
            onClick={() => navigate("profile")}
          >
            {t("Cancel")}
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
        ← {t("Back to @{username}", { username })}
      </button>
      <h2 style={{ margin: "12px 0" }}>{page === "followers" ? t("Followers") : t("Following")}</h2>
      <div id="users-list" className="card">
        {error ? (
          <div className="error-msg">{t(error.message || "Failed to load")}</div>
        ) : !data ? (
          t("Loading...")
        ) : !data.length ? (
          <div className="muted">{t("Nobody here yet.")}</div>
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
