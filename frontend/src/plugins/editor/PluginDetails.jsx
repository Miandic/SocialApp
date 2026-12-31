import { t } from "../../shared/i18n.js";
import { useState } from "react";
import { plugins } from "../../api.js";
import { useSession, useTask } from "../../shared/hooks.js";
import { useLibraryResource } from "./library.js";
import { pluginUrl } from "../../shared/links.js";

export function VersionMenu({ plugin, owner, select, toggleStable, selected = plugin.version_id }) {
  const [all, setAll] = useState(false);
  const latest = plugin.versions[0];
  const stable = plugin.versions.find((item) => item.stable);
  if (!latest) return null;

  function choice(version, label) {
    return (
      <button
        type="button"
        className="version-choice"
        aria-label={label}
        aria-pressed={!!version && version.id === selected}
        disabled={!version}
        onClick={() => select(version)}
      >
        {label}
      </button>
    );
  }

  return (
    <div className="version-menu">
      {all ? (
        <>
          <button type="button" className="library-link" onClick={() => setAll(false)}>
            {t("← Quick selection")}
          </button>
          {plugin.versions.map((version) => (
            <div className="library-row" key={version.id}>
              {choice(version, "v" + version.version + (version.stable ? " (" + t("stable") + ")" : ""))}
              {owner && (
                <label className="version-stable">
                  <input
                    type="checkbox"
                    checked={version.stable}
                    onChange={() => toggleStable(version)}
                    aria-label={t("Stable") + " v" + version.version}
                  />
                  {t("stable")}
                </label>
              )}
            </div>
          ))}
        </>
      ) : (
        <>
          {choice(latest, t("Latest") + " (v" + latest.version + ")")}
          {choice(stable, stable ? t("Stable") + " (v" + stable.version + ")" : t("Stable"))}
          <button type="button" className="library-link" onClick={() => setAll(true)}>
            {t("Show all options →")}
          </button>
        </>
      )}
    </div>
  );
}

function ConfirmAction({ label, confirm, perform }) {
  const [asking, setAsking] = useState(false);
  return asking ? (
    <div className="library-confirm">
      <span>{confirm}</span>
      <button type="button" onClick={() => setAsking(false)}>
        {t("Cancel")}
      </button>
      <button
        type="button"
        onClick={() => {
          setAsking(false);
          perform();
        }}
      >
        {t("Confirm")}
      </button>
    </div>
  ) : (
    <button type="button" className="library-link" onClick={() => setAsking(true)}>
      {label}
    </button>
  );
}

export default function PluginDetails({ id, back, edit, activate }) {
  const { user, toast } = useSession();
  const { data: plugin, error: loadError, reload } = useLibraryResource(plugins.get, id);
  const { busy, run, error } = useTask();
  const [candidate, setCandidate] = useState(null);
  const owner = plugin?.author_id === user.id;

  function change(action, done = reload) {
    run(async () => {
      await action();
      done();
    });
  }

  function pin(version) {
    change(() => plugins.select(id, version.id), back);
  }

  function select(version) {
    if (owner || plugin.version_id === version.id) return pin(version);
    run(async () => {
      const source = await plugins.source(id, version.id);
      setCandidate({ version, source });
    });
  }

  function editLatest() {
    run(async () => {
      const source = plugin.draft ?? (await plugins.source(id, plugin.versions[0].id));
      edit({ plugin, source });
    });
  }

  return (
    <section className="plugin-details">
      {(loadError || error) && (
        <div role="alert" className="plugin-error">
          {t(loadError?.message || error)}
        </div>
      )}
      {!plugin && !loadError && <p role="status">{t("Loading…")}</p>}
      {plugin && !loadError && (
        <fieldset disabled={busy}>
          <h4>{plugin.name}</h4>
          <small>
            @{plugin.username}
            {plugin.version && t(", selected v{version}", { version: plugin.version })}
          </small>
          {plugin.description && <p>{plugin.description}</p>}
          {!plugin.deleted && plugin.versions.length > 0 && (
            <a className="plugin-link" href={pluginUrl(id)} onClick={back}>
              {t("Plugin page")}
            </a>
          )}
          {candidate ? (
            <>
              <p>
                {t("Use with caution. Plugin v{version} may contain JavaScript.", { version: candidate.version.version })}
              </p>
              {["html", "css", "js"].map(
                (key) =>
                  candidate.source[key] && (
                    <details key={key}>
                      <summary>{key.toUpperCase()}</summary>
                      <pre>{candidate.source[key]}</pre>
                    </details>
                  ),
              )}
              <div className="template-actions">
                <button type="button" className="btn btn-outline" onClick={() => setCandidate(null)}>
                  {t("Cancel")}
                </button>
                <button type="button" className="btn" onClick={() => pin(candidate.version)}>
                  {plugin.version_id ? t("Select") : t("Add to library")}
                </button>
              </div>
            </>
          ) : (
            <>
              {activate && plugin.version_id && (
                <div className="library-tools">
                  <button type="button" className="library-link" onClick={() => activate(plugin)}>
                    {t("Configure insertion")}
                  </button>
                  <button
                    type="button"
                    className="library-link"
                    onClick={() => change(() => plugins.favorite(id, !plugin.is_favorite), back)}
                  >
                    {plugin.is_favorite ? t("Remove from favorites") : t("Add to favorites")}
                  </button>
                </div>
              )}
              {!plugin.deleted ? (
                <VersionMenu
                  plugin={plugin}
                  owner={owner}
                  select={select}
                  toggleStable={(v) => change(() => plugins.stable(id, v.id, !v.stable))}
                />
              ) : (
                <p>{t("Plugin deleted")}</p>
              )}
              {owner && (
                <div className="library-tools">
                  <button type="button" className="library-link" onClick={editLatest}>
                    {plugin.has_draft ? t("Edit draft") : t("New version")}
                  </button>
                  {plugin.versions.length > 0 && (
                    <button
                      type="button"
                      className="library-link"
                      onClick={() =>
                        run(async () => {
                          await navigator.clipboard.writeText(id);
                          toast(t("Plugin ID copied"));
                        })
                      }
                    >
                      {t("Copy ID")}
                    </button>
                  )}
                </div>
              )}
              <div className="library-tools">
                {plugin.version_id && (
                  <ConfirmAction
                    label={t("Remove from library")}
                    confirm={t("Remove the selected version from the library?")}
                    perform={() => change(() => plugins.remove(id), back)}
                  />
                )}
                {owner && (
                  <ConfirmAction
                    label={t("Delete plugin")}
                    confirm={t("Delete the plugin and its draft? This cannot be undone.")}
                    perform={() => change(() => plugins.delete(id), back)}
                  />
                )}
              </div>
            </>
          )}
        </fieldset>
      )}
    </section>
  );
}
