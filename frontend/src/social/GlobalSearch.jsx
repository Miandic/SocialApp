import { t } from "../shared/i18n.js";
import { useCallback, useEffect, useRef, useState } from "react";
import { search } from "../api.js";
import Avatar from "../shared/Avatar.jsx";
import { Text } from "../shared/Emoji.jsx";
import { pluginUrl, profileUrl } from "../shared/links.js";

function SearchIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="2" strokeLinecap="round" aria-hidden="true">
      <circle cx="10.5" cy="10.5" r="7" />
      <path d="m16 16 5 5" />
    </svg>
  );
}

function Results({ query, close }) {
  const [results, setResults] = useState({ users: [], plugins: [] });
  const [offset, setOffset] = useState(0);
  const [retry, setRetry] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError("");
    const timer = setTimeout(async () => {
      try {
        const page = await search(query, offset, controller.signal);
        if (controller.signal.aborted) return;
        setResults((prev) => ({
          users: [...prev.users, ...page.users],
          plugins: [...prev.plugins, ...page.plugins],
          hasMore: page.has_more,
        }));
      } catch (err) {
        if (!controller.signal.aborted) setError(err.message || "Search failed");
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }, offset || retry ? 0 : 250);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query, offset, retry]);

  const { users, plugins, hasMore } = results;
  const loaded = Math.max(users.length, plugins.length);
  return (
    <div className="search-results" aria-busy={loading}>
      {users.length > 0 && (
        <section aria-label={t("Users")}>
          <h2>{t("Users")}</h2>
          {users.map((user) => (
            <a key={user.id} href={profileUrl(user.username)} onClick={close}>
              <Avatar small profile={user} />
              <div>
                <strong><Text text={user.display_name || user.username} /></strong>
                <small>@{user.username}</small>
              </div>
            </a>
          ))}
        </section>
      )}
      {plugins.length > 0 && (
        <section aria-label={t("Plugins")}>
          <h2>{t("Plugins")}</h2>
          {plugins.map((plugin) => (
            <a key={plugin.id} href={pluginUrl(plugin.id)} onClick={close}>
              <span className="search-plugin-icon" aria-hidden="true">&lt;/&gt;</span>
              <div>
                <strong><Text text={plugin.name} /></strong>
                <small>@{plugin.username}</small>
              </div>
              <span className="search-version">v{plugin.version}</span>
            </a>
          ))}
        </section>
      )}
      {loading ? (
        <p role="status">{t("Searching…")}</p>
      ) : error ? (
        <p role="alert">
          {t(error)} <button type="button" className="view-control" onClick={() => setRetry(retry + 1)}>{t("Retry")}</button>
        </p>
      ) : !loaded ? (
        <p role="status">{t("No results found")}</p>
      ) : hasMore && (
        <button type="button" className="view-control search-more" onClick={() => setOffset(loaded)}>
          {t("Show more")}
        </button>
      )}
    </div>
  );
}

function SearchDialog({ close }) {
  const dialog = useRef(null);
  const input = useRef(null);
  const [query, setQuery] = useState("");
  const term = query.trim();

  useEffect(() => {
    const node = dialog.current;
    node.showModal();
    input.current.focus();
    window.addEventListener("hashchange", close);
    return () => {
      window.removeEventListener("hashchange", close);
      node.close();
    };
  }, [close]);

  function onKeyDown(event) {
    if (event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === "Escape") {
      event.preventDefault();
      close();
      return;
    }
    if (!["ArrowDown", "ArrowUp", "Enter"].includes(event.key)) return;
    const links = Array.from(dialog.current.querySelectorAll("a"));
    if (event.key === "Enter") {
      if (event.target === input.current) links[0]?.click();
      return;
    }
    const stops = [input.current, ...links];
    const current = stops.indexOf(event.target);
    if (current < 0) return;
    event.preventDefault();
    stops[current + (event.key === "ArrowDown" ? 1 : -1)]?.focus();
  }

  return (
    <dialog
      className="global-search"
      ref={dialog}
      aria-label={t("Search")}
      onKeyDown={onKeyDown}
      onCancel={close}
      onClick={(event) => { if (event.target === dialog.current) close(); }}
    >
      <div className="search-field">
        <SearchIcon />
        <input
          ref={input}
          type="search"
          aria-label={t("Users and plugins")}
          placeholder={t("Users and plugins")}
          autoComplete="off"
          maxLength={100}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <button type="button" className="view-control" aria-label={t("Close search")} onClick={close}>×</button>
      </div>
      {term && term !== "@" && <Results key={term} query={term} close={close} />}
    </dialog>
  );
}

export default function GlobalSearch() {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  return (
    <>
      <button
        type="button"
        className="view-control search-trigger"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(true)}
      >
        <SearchIcon /> {t("Search")}
      </button>
      {open && <SearchDialog close={close} />}
    </>
  );
}
