import { t } from "../../shared/i18n.js";
import { useLayoutEffect, useRef, useState } from "react";
import { plugins } from "../../api.js";
import { useSession, useTask } from "../../shared/hooks.js";
import ContextPopup from "../../shared/ContextPopup.jsx";
import PluginCard from "./PluginCard.jsx";
import { describeTemplate } from "../templates.js";
import { importTemplate, localTemplates, useLibraryResource } from "./library.js";
import PluginDetails from "./PluginDetails.jsx";

const filters = [
  ["mine", "Mine"],
  ["added", "Added"],
  ["favorite", "Favorites", "★"],
  ["recent", "Recent", "◷"],
];

const empty = {
  mine: "You have no plugins of your own yet",
  added: "You haven’t added any plugins yet",
  favorite: "You have no favorite plugins yet",
  recent: "Recently used plugins will appear here",
};

function visiblePlugins(list, section, user) {
  switch (section) {
    case "mine":
      return list.filter((item) => item.author_id === user.id);
    case "added":
      return list.filter((item) => item.author_id !== user.id);
    case "favorite":
      return list.filter((item) => item.is_favorite);
    case "recent":
      return list
        .filter((item) => item.last_used_at)
        .sort((a, b) => Date.parse(b.last_used_at) - Date.parse(a.last_used_at));
  }
}

function BrowserCards({ storageKey, renderCard, fallback }) {
  let items;
  try {
    items = localTemplates(storageKey);
  } catch {
    return <p role="alert">{t("Could not read local templates. Your data is still in this browser.")}</p>;
  }
  if (!items.length) return fallback;
  return items.map((item, index) => {
    if (!item || !["id", "name", "html", "css", "js", "kind"].every((key) => typeof item[key] === "string")) {
      return <p key={index}>{t("Could not read the template. It is still in this browser.")}</p>;
    }
    return renderCard(item, "local");
  });
}

function LocalActions({ item, storageKey, done }) {
  const { busy, run, error } = useTask();
  return (
    <div className="import-templates">
      <button
        type="button"
        className="library-link"
        disabled={busy}
        onClick={() =>
          run(async () => {
            await importTemplate(storageKey, item);
            done();
          })
        }
      >
        {t("Import and release v1")}
      </button>
      {error && (
        <div role="alert" className="plugin-error">
          {t(error)}
        </div>
      )}
    </div>
  );
}

export default function PersonalTemplates({ choose, select, browse }) {
  const { user, navigate } = useSession();
  const { data, error: loadError, reload } = useLibraryResource(plugins.list);
  const { run, busy, error, setError } = useTask();
  const [section, setSection] = useState(browse.section);
  const grid = useRef(null);
  const [menu, setMenu] = useState(null);
  const storageKey = "diffract:templates:v1:" + user.id;
  const items = visiblePlugins(data ?? [], section, user);
  const emptyState = data && !loadError && !items.length && (
    <p className="library-empty" role="status">{t(empty[section])}</p>
  );

  // Restore after the cards have loaded, including when P remounts the panel.
  useLayoutEffect(() => {
    if (!data) return;
    const cards = grid.current;
    cards.scrollTop = browse.offsets[section] ?? 0;
    function remember() {
      browse.offsets[section] = cards.scrollTop;
    }
    cards.addEventListener("scroll", remember);
    return () => cards.removeEventListener("scroll", remember);
  }, [browse, section, data]);

  function back() {
    setMenu(null);
    reload();
  }

  function edit(value) {
    setMenu(null);
    navigate("plugin", value);
  }

  function open(item, origin) {
    setMenu(null);
    if (origin === "local") return select(describeTemplate(item));
    run(async () => {
      const source = await plugins.source(item.id, item.version_id);
      if (grid.current && browse.section === section) select(describeTemplate({ ...item, ...source }));
    });
  }

  function card(item, origin) {
    return (
      <PluginCard
        key={origin + "-" + (item.id ?? item.name)}
        item={item}
        open={origin !== "server" || item.version_id ? () => open(item, origin) : null}
        showMenu={(point) => setMenu({ point, item, origin })}
      />
    );
  }

  return (
    <>
      <div className="library-filters" role="group" aria-label={t("Library sections")}>
        {filters.map(([key, title, icon]) => (
          <button
            type="button"
            key={key}
            aria-pressed={section === key}
            aria-label={t(title)}
            title={t(title)}
            onClick={() => {
              browse.section = key;
              setSection(key);
              setError("");
            }}
          >
            {icon || t(title)}
          </button>
        ))}
      </div>
      {loadError && (
        <p role="alert">
          {t("Could not load the library.")}{" "}
          <button type="button" className="library-link" onClick={reload}>
            {t("Retry")}
          </button>
        </p>
      )}
      {error && (
        <div role="alert" className="plugin-error">
          {t(error)}
        </div>
      )}
      <div ref={grid} className="plugin-grid" role="group" aria-label={t("Plugins")} inert={busy}>
        {(section === "mine" || section === "added") && (
          <button
            type="button"
            className="plugin-card plugin-create"
            onClick={() => {
              if (section !== "mine") return edit({ lookup: true });
              // Creating a plugin copies code only. Sender files stay with the message.
              const { html, css, js } = choose().source;
              edit({ source: { html, css, js } });
            }}
          >
            <span aria-hidden="true">+</span>
            <strong>{section === "mine" ? t("Create sticker") : t("Add by ID")}</strong>
          </button>
        )}
        {items.map((item) => card(item, "server"))}
        {section === "mine"
          ? <BrowserCards storageKey={storageKey} renderCard={card} fallback={emptyState} />
          : emptyState}
      </div>
      {menu && (
        <ContextPopup
          point={menu.point}
          close={() => setMenu(null)}
          className="plugin-popup"
          role="dialog"
          aria-label={t("Plugin actions for {name}", { name: menu.item.name })}
        >
          {menu.origin === "server" ? (
            <PluginDetails
              key={menu.item.id}
              id={menu.item.id}
              back={back}
              edit={edit}
              activate={(item) => open(item, "server")}
            />
          ) : (
            <>
              <h4>{menu.item.name}</h4>
              <button type="button" className="library-link" onClick={() => open(menu.item, menu.origin)}>
                {t("Configure insertion")}
              </button>
              <LocalActions item={menu.item} storageKey={storageKey} done={back} />
            </>
          )}
        </ContextPopup>
      )}
    </>
  );
}
