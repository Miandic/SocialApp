import { t, locale } from "../../shared/i18n.js";
import { useCallback, useMemo, useState } from "react";
import { plugins } from "../../api.js";
import { mediaToken, readAssets } from "../media/resources.js";
import { useResource, useSession, useTask } from "../../shared/hooks.js";
import { pluginUrl } from "../../shared/links.js";
import { useLibraryResource } from "./library.js";
import { VersionMenu } from "./PluginDetails.jsx";
import { SourceTabs } from "./SourceTabs.jsx";
import TemplateSettings, { sample } from "./TemplateSettings.jsx";

function VersionSource({ id, version, pinned, reload }) {
  const load = useCallback((versionId) => plugins.source(id, versionId), [id]);
  const { data: source, error, reload: retry } = useResource(load, version.id);
  const [tab, setTab] = useState("html");
  const [preview, setPreview] = useState(false);
  const example = useMemo(() => source && sample(source), [source, locale]);
  const save = useTask();
  const selected = pinned?.id === version.id;

  function pin() {
    save.run(async () => {
      await plugins.select(id, version.id);
      reload();
    });
  }

  if (error) return (
    <p className="plugin-error" role="alert">
      {t(error.message)} <button className="library-link" onClick={retry}>{t("Retry")}</button>
    </p>
  );
  if (!source) return <p role="status">{t("Loading…")}</p>;
  return (
    <section className="version-source">
      <div className="release-heading">
        <h2>v{version.version}{version.stable && " (" + t("stable") + ")"}</h2>
        <span>{t(source.kind)}</span>
        <time dateTime={version.created_at}>{new Date(version.created_at).toLocaleDateString(locale)}</time>
      </div>
      <div className="release-code">
        <SourceTabs label={t("Source code")} tab={tab} onChange={setTab} />
        <pre role="tabpanel">{source[tab]}</pre>
        {source.resources.length > 0 && (
          <details>
            <summary>{t("Resources")}</summary>
            <pre>{[
              ...source.resources.filter(value => !value.startsWith("media:")),
              ...readAssets(source.resources).map(item => item.name + " · " + mediaToken(item)),
            ].join("\n")}</pre>
          </details>
        )}
      </div>
      <div className="release-actions">
        <button className="btn btn-outline" aria-expanded={preview} onClick={() => setPreview(!preview)}>
          {preview ? t("Hide preview") : t("Preview")}
        </button>
        <button className="btn" disabled={selected || save.busy} onClick={pin}>
          {selected ? t("In library") : pinned ? t("Select v{version}", { version: version.version }) : t("Add to library")}
        </button>
      </div>
      {!selected && (
        <p className="release-warning">{t("Use with caution. The plugin may contain JavaScript.")}</p>
      )}
      {save.error && <p role="alert" className="plugin-error">{t(save.error)}</p>}
      {preview && <div className="plugin-sample"><TemplateSettings {...example} /></div>}
    </section>
  );
}

function Release({ plugin, reload }) {
  const { toast, navigate } = useSession();
  const [versionId, setVersionId] = useState(plugin.versions[0].id);
  const version = plugin.versions.find((item) => item.id === versionId) ?? plugin.versions[0];
  const pinned = plugin.versions.find((item) => item.id === plugin.pinned_version_id);
  const { busy, run, error } = useTask();

  function copyLink() {
    run(async () => {
      await navigator.clipboard.writeText(pluginUrl(plugin.id));
      toast(t("Plugin link copied"));
    });
  }

  function like() {
    run(async () => {
      await plugins.setLiked(plugin.id, !plugin.is_liked);
      reload();
    });
  }

  return (
    <>
      <div className="release-info">
        <button
          className="view-control plugin-link"
          onClick={() => navigate("profile", { username: plugin.username, section: "plugins" })}
        >
          @{plugin.username}
        </button>
        <div className="release-actions">
          <button type="button" className="btn btn-outline" onClick={copyLink} disabled={busy}>
            {t("Copy link")}
          </button>
          <button
            type="button"
            className="btn btn-outline plugin-like"
            aria-label={plugin.is_liked ? t("Unlike plugin") : t("Like plugin")}
            aria-pressed={plugin.is_liked}
            onClick={like}
            disabled={busy}
          >
            {plugin.is_liked ? "♥" : "♡"} {plugin.like_count}
          </button>
        </div>
      </div>
      {error && <p role="alert" className="plugin-error">{t(error)}</p>}
      {plugin.description && <p className="release-description">{plugin.description}</p>}
      <div className="release-layout">
        <aside>
          <h2>{t("Versions")}</h2>
          {pinned && <p className="muted">{t("In library v{version}", { version: pinned.version })}</p>}
          <VersionMenu plugin={plugin} selected={version.id} select={(item) => setVersionId(item.id)} />
        </aside>
        <VersionSource key={version.id} id={plugin.id} {...{ version, pinned, reload }} />
      </div>
    </>
  );
}

export default function PluginOverview({ id, cancel }) {
  const { data, error, reload } = useLibraryResource(plugins.overview, id);
  return (
    <section className="plugin-page plugin-overview" aria-label={t("Plugin page")}>
      <div className="plugin-page-header">
        <button className="plugin-icon" aria-label={t("Back")} onClick={cancel}>←</button>
        <h1>{data?.name ?? t("Plugin")}</h1>
      </div>
      {error ? (
        <p role="alert" className="plugin-error">
          {t(error.message)} <button className="library-link" onClick={reload}>{t("Retry")}</button>
        </p>
      ) : data ? (
        <Release plugin={data} reload={reload} />
      ) : <p role="status">{t("Loading…")}</p>}
    </section>
  );
}
