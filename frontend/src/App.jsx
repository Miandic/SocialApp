import { useCallback, useEffect, useRef, useState } from "react";
import { auth, notifications } from "./api.js";
import { Session } from "./shared/hooks.js";
import AuthForm from "./auth/AuthForm.jsx";
import { Feed, PostPage } from "./social/Posts.jsx";
import { Profile, EditProfile, FollowList } from "./social/Profile.jsx";
import Notifications from "./social/Notifications.jsx";
import Chats from "./chat/Chats.jsx";
import { useConnection } from "./chat/useConnection.js";
import DeviceBanners from "./devices/DeviceBanners.jsx";

const pages = {
  feed: Feed,
  post: PostPage,
  profile: Profile,
  profileEdit: EditProfile,
  followers: FollowList,
  following: FollowList,
  notifications: Notifications,
  chats: Chats,
};
const tabs = { feed: "Feed", chats: "Chats", notifications: "Notifications", profile: "Profile" };
const parentTab = { post: "feed", profileEdit: "profile", followers: "profile", following: "profile" };

function Header({ page, navigate, logout, count }) {
  return (
    <header id="header">
      <button className="logo view-control" data-page="feed" type="button" onClick={() => navigate("feed")}>
        Diffract
      </button>
      <nav className="nav-links" aria-label="Main">
        {Object.entries(tabs).map(([key, title]) => (
          <button
            key={key}
            className="view-control"
            data-page={key}
            type="button"
            aria-current={(parentTab[page] ?? page) === key ? "page" : undefined}
            onClick={() => navigate(key)}
          >
            {title}
            {key === "notifications" && (
              <span
                id="notif-badge"
                className="notif-badge"
                style={{ display: count ? "inline-block" : "none" }}
              >
                {count > 99 ? "99+" : count}
              </span>
            )}
          </button>
        ))}
        <button className="view-control" id="logout-btn" type="button" onClick={logout}>
          Logout
        </button>
      </nav>
    </header>
  );
}

function Toast({ message, dismiss }) {
  const [fade, setFade] = useState(false);
  useEffect(() => {
    const start = setTimeout(() => setFade(true), 2000);
    const end = setTimeout(() => dismiss(null), 2800);
    return () => {
      clearTimeout(start);
      clearTimeout(end);
    };
  }, [dismiss]);
  return (
    <div role="status" className={"toast" + (fade ? " toast-fade" : "")}>
      {message}
    </div>
  );
}

function Workspace({ user, route, navigate, logout, children }) {
  const [count, setCount] = useState(0);
  const [notice, setNotice] = useState(null);
  const toast = useCallback((text) => setNotice({ text, id: Date.now() }), []);
  const chat = useConnection(user.id, toast);
  const refreshBadge = useCallback(async () => {
    try {
      const { count } = await notifications.unreadCount();
      setCount(count);
    } catch {
      /* Retry on the next poll. */
    }
  }, []);
  useEffect(() => {
    refreshBadge();
    const timer = setInterval(refreshBadge, 30_000);
    return () => clearInterval(timer);
  }, [refreshBadge, route]);

  return (
    <Session.Provider value={{ user, navigate, toast, chat, refreshBadge }}>
      <Header page={route.page} {...{ navigate, logout, count }} />
      {children}
      <DeviceBanners />
      {notice && <Toast key={notice.id} message={notice.text} dismiss={setNotice} />}
    </Session.Provider>
  );
}

export default function App() {
  const [user, setUser] = useState(null);
  const [restoring, setRestoring] = useState(auth.isLoggedIn);
  const [route, setRoute] = useState({ page: "login", key: 0 });
  const main = useRef(null);

  const navigate = useCallback((page, params = {}) => {
    setRoute((previous) => ({ page, params, key: previous.key + 1 }));
  }, []);

  const reset = useCallback(() => {
    auth.clearTokens();
    setUser(null);
    setRestoring(false);
    navigate("login");
  }, [navigate]);

  useEffect(() => {
    window.addEventListener("auth:logout", reset);
    return () => window.removeEventListener("auth:logout", reset);
  }, [reset]);

  const enter = useCallback(
    (account) => {
      setUser(account);
      setRestoring(false);
      navigate("feed");
    },
    [navigate],
  );

  useEffect(() => {
    if (!restoring) return;
    let active = true;
    auth
      .me()
      .then((account) => {
        if (active) enter(account);
      })
      .catch(() => {
        if (active) reset();
      });
    return () => {
      active = false;
    };
  }, [restoring, reset, enter]);

  useEffect(() => {
    if (route.key) main.current?.focus();
  }, [route]);

  function signedIn({ user, access_token, refresh_token }) {
    auth.setTokens(access_token, refresh_token);
    enter(user);
  }

  async function logout() {
    try {
      await auth.logout();
    } catch {
      /* Always end the local session. */
    }
    reset();
  }

  const Page = pages[route.page];
  const content = (
    <main id="main" tabIndex={-1} ref={main}>
      {user ? (
        <Page key={route.key} page={route.page} {...route.params} />
      ) : (
        !restoring && <AuthForm key={route.key} mode={route.page} {...{ navigate, signedIn }} />
      )}
    </main>
  );

  if (!user)
    return (
      <>
        <header id="header">
          <div className="logo">Diffract</div>
        </header>
        {content}
      </>
    );
  return (
    <Workspace key={user.id} {...{ user, route, navigate, logout }}>
      {content}
    </Workspace>
  );
}
