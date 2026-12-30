import { locale, t } from "../../shared/i18n.js";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { plugins } from "../../api.js";
import { useTask } from "../../shared/hooks.js";
import { createDocument } from "../document.js";
import { createUniform, isMedia, readFields, schemaError } from "../uniforms.js";
import { MAX_FILES, publishAssets, readAssets } from "../media/resources.js";
import FilePicker from "./FilePicker.jsx";
import UniformEditor from "./UniformEditor.jsx";
import SourceEditor from "./SourceEditor.jsx";
import { SourceTabs } from "./SourceTabs.jsx";
import TemplateSettings, { prepareTemplate, sample } from "./TemplateSettings.jsx";
import { versionSource } from "./library.js";

function checkRelease(source, assets) {
  createDocument({ ...source, media: assets });
  // Required files are supplied by the sender, never saved as defaults.
  const fields = source.uniforms.map((field) => isMedia(field.type) ? { ...field, required: false } : field);
  const { error } = prepareTemplate(sample({ ...source, assets }, source.kind, fields));
  if (error) throw new Error(error.message);
}

export default function PluginDraft({ plugin, source, cancel, stickerGuard, recovery, onEditorError }) {
  const editor = useRef(null);
  const upload = useRef(null);
  useLayoutEffect(() => () => upload.current?.abort(), []);
  const [draft] = useState(() => ({ source, range: { from: 0, to: 0 } }));
  const [name, setName] = useState(plugin?.name ?? "");
  const [description, setDescription] = useState(plugin?.description ?? "");
  const [cover, setCover] = useState(plugin?.cover ?? "");
  const [resources, setResources] = useState(() =>
    (source.resources ?? []).filter((link) => !link.startsWith("media:")).join("\n"));
  const [assets, setAssets] = useState(() => recovery.current?.assets ?? readAssets(source.resources, true));
  const [kind, setKind] = useState(
    source.kind ?? (source.html.includes("{{selection}}") ? "Modifier" : "Inline"),
  );
  const [stable, setStable] = useState(false);
  const [tab, setTab] = useState(recovery.current?.tab ?? "html");
  const [code, setCode] = useState(source);
  const [editingFields, setEditingFields] = useState(false);
  const [custom, setCustom] = useState(() => {
    if (recovery.current?.uniforms) return recovery.current.uniforms;
    if (!plugin) return null;
    if (plugin.has_draft && source.uniforms?.length === 0) return [];
    return readFields(source);
  });
  const fields = useMemo(() => custom ?? readFields(code), [custom, code]);
  const preview = useMemo(() => sample({ ...code, assets }, kind, fields), [code, kind, fields, assets, locale]);
  const { run, busy, error } = useTask();
  const next = (plugin?.versions[0]?.version ?? 0) + 1;
  const metadata = JSON.stringify([name, description, cover, resources, assets, kind, stable, custom]);
  const initialMetadata = useRef(metadata);

  useLayoutEffect(() => {
    function dirty() {
      if (metadata !== initialMetadata.current) return true;
      // The preview is debounced. Read the editor itself even on an immediate exit.
      const current = editor.current.snapshot().source;
      return ["html", "css", "js"].some((key) => current[key] !== source[key]);
    }
    function warn(event) {
      if (!dirty()) return;
      event.preventDefault();
      event.returnValue = true;
    }
    stickerGuard.current = dirty;
    window.addEventListener("beforeunload", warn);
    return () => {
      stickerGuard.current = null;
      window.removeEventListener("beforeunload", warn);
    };
  }, [metadata, source, stickerGuard]);

  useEffect(() => {
    const input = editor.current;
    let timer;
    function update() {
      clearTimeout(timer);
      timer = setTimeout(() => setCode(input.snapshot().source), 400);
    }
    setCode(input.snapshot().source);
    const unsubscribe = input.subscribe(update);
    return () => {
      clearTimeout(timer);
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    editor.current.markIssue(preview.issue);
  }, [preview]);

  function changeFields(next) {
    recovery.current.uniforms = next;
    setCustom(next);
  }

  function showFields() {
    setCode(editor.current.snapshot().source);
    setEditingFields(true);
  }

  function showCode(name) {
    setEditingFields(false);
    setTab(name);
    if (tab === name) requestAnimationFrame(() => editor.current?.focus());
  }

  function snapshot() {
    const links = resources
      .split("\n")
      .map((link) => link.trim())
      .filter(Boolean);
    return versionSource({ ...editor.current.snapshot().source, kind, resources: links, uniforms: custom });
  }

  function save(release) {
    run(async () => {
      const current = snapshot();
      if (current.resources.some((link) => link.startsWith("media:"))) throw new Error(t("Invalid media resource"));
      if (assets.length + current.resources.length > MAX_FILES)
        throw new Error(t("Select up to {count} files.", { count: MAX_FILES }));
      if (release) checkRelease(current, assets);
      const controller = new AbortController();
      upload.current = controller;
      current.resources.push(...await publishAssets(assets, controller.signal));
      controller.signal.throwIfAborted();
      await plugins.save(plugin?.id, {
        name: name.trim(),
        description,
        cover,
        source: current,
        revision: plugin?.revision,
        release,
        stable,
      });
      if (!controller.signal.aborted) cancel(true);
    });
  }

  return (
    <section className="plugin-page" aria-label={t("Plugin editor")}>
      <div className="plugin-page-header">
        <button
          type="button"
          className="plugin-icon"
          aria-label={t("Back to library")}
          disabled={busy}
          onClick={cancel}
        >
          ←
        </button>
        <h1>{!plugin ? t("Create sticker") : plugin.has_draft ? t("Edit draft") : t("New version")}</h1>
        <div className="plugin-page-actions">
          <button
            type="button"
            className="btn btn-outline"
            disabled={busy || !name.trim() || !!schemaError(fields)}
            onClick={() => save(false)}
          >
            {t("Save draft")}
          </button>
          <button
            type="button"
            className="btn"
            disabled={busy || !name.trim() || !!preview.issue}
            onClick={() => save(true)}
          >
            {t("Release v{version}", { version: next })}
          </button>
        </div>
      </div>
      {error && (
        <div role="alert" className="plugin-error">
          {t(error)}
        </div>
      )}
      <fieldset className="plugin-identity" disabled={busy}>
        <label>
          {t("Title")}
          <input maxLength={80} value={name} onChange={(event) => setName(event.target.value)} />
        </label>
        <label>
          {t("Insertion")}
          <select value={kind} onChange={(event) => setKind(event.target.value)}>
            <option value="Inline">{t("Inline")}</option>
            <option value="Block">{t("Block")}</option>
            <option value="Modifier">{t("Modifier")}</option>
          </select>
        </label>
        <label className="draft-stable">
          <input type="checkbox" checked={stable} onChange={(event) => setStable(event.target.checked)} />
          {t("Stable")}
        </label>
      </fieldset>
      <div className="plugin-workspace">
        <div className="plugin-code" inert={busy}>
          <SourceTabs label={t("Plugin code")} tab={editingFields ? "uniforms" : tab} onChange={showCode}>
            <button type="button" role="tab" aria-selected={editingFields} onClick={showFields}>
              {t("Uniforms")}
            </button>
          </SourceTabs>
          {editingFields && (
            <UniformEditor
              fields={fields}
              change={changeFields}
              rename={(previous, next) => {
                editor.current.renameUniform(previous, next);
                setCode(editor.current.snapshot().source);
              }}
            />
          )}
          <div hidden={editingFields}>
            <SourceEditor
              fields={preview.template.fields}
              ref={editor}
              draft={draft}
              tab={tab}
              recovery={recovery}
              onEditorError={onEditorError}
            />
          </div>
        </div>
        <div className="plugin-inspector">
          <section className="plugin-sample">
            <TemplateSettings key={JSON.stringify(fields)} {...preview} />
          </section>
          <fieldset className="plugin-metadata" disabled={busy}>
            <label>
              {t("Description")}
              <textarea
                maxLength={2000}
                value={description}
                onChange={(event) => setDescription(event.target.value)}
              />
            </label>
            <label>
              {t("Cover URL")}
              <input maxLength={2048} value={cover} onChange={(event) => setCover(event.target.value)} />
            </label>
            <label>
              {t("Resource URLs")}
              <textarea value={resources} onChange={(event) => setResources(event.target.value)} />
            </label>
            <FilePicker assets field={{ ...createUniform("File"), label: t("Plugin files"),
              multiple: true, required: false, maxCount: MAX_FILES }} value={assets}
              change={(next) => {
                recovery.current.assets = next;
                setAssets(next);
              }} />
          </fieldset>
        </div>
      </div>
    </section>
  );
}
