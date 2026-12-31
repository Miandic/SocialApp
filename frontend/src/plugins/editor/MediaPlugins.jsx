import { useRef } from "react";
import { t } from "../../shared/i18n.js";
import { useTask } from "../../shared/hooks.js";
import { plugins } from "../../api.js";
import { localMedia } from "../media/resources.js";
import { describeTemplate } from "../templates.js";
import { compatibleFields } from "../uniforms.js";
import { useLibraryResource } from "./library.js";
import { PluginFace } from "./PluginCard.jsx";

export default function MediaPlugins({ files, select, cancel }) {
  const { data, error: loadError, reload } = useLibraryResource(plugins.list);
  const { run, busy, error } = useTask();
  const panel = useRef(null);
  const choices = (data ?? []).flatMap((item) => {
    if (!item.version_id) return [];
    const matching = compatibleFields(item.uniforms, files);
    return matching.map((field) => ({
      item,
      field,
      label: matching.length > 1 ? item.name + " · " + field.label : item.name,
    }));
  });

  function choose({ item, field }) {
    run(async () => {
      const source = await plugins.source(item.id, item.version_id);
      if (!panel.current) return;
      const template = describeTemplate({ ...item, ...source });
      select({ ...template, prefill: { [field.name]: files.map(localMedia) } });
    });
  }

  return (
    <div ref={panel}>
      <div className="plugin-heading">
        <h3>{t("Choose a plugin")}</h3>
        <button type="button" className="plugin-icon" aria-label={t("Cancel")} onClick={cancel}>×</button>
      </div>
      <p className="media-names">{files.map((file) => file.name).join(", ")}</p>
      {loadError ? (
        <p role="alert">
          {t("Could not load the library.")}{" "}
          <button type="button" className="library-link" onClick={reload}>{t("Retry")}</button>
        </p>
      ) : !data ? <p role="status">{t("Loading plugins…")}</p> : !choices.length && (
        <p role="status">{t("No plugins in your library accept these files.")}</p>
      )}
      {error && <p role="alert" className="plugin-error">{t(error)}</p>}
      <div className="plugin-grid" inert={busy}>
        {choices.map((choice) => (
          <button type="button" className="plugin-card" aria-label={choice.label} key={choice.item.id + choice.field.name}
            onClick={() => choose(choice)}>
            <PluginFace item={choice.item}>{choice.field.label}</PluginFace>
          </button>
        ))}
      </div>
    </div>
  );
}
