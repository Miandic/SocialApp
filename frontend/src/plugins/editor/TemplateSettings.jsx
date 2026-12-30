import { locale, t } from "../../shared/i18n.js";
import { useMemo, useState } from "react";
import { isMedia, isNumeric, readFields, referenceIssue, schemaError } from "../uniforms.js";
import FilePicker from "./FilePicker.jsx";
import { applyTemplate, insertionId } from "../templates.js";
import { createDocument } from "../document.js";
import DocumentFrame from "../runtime/DocumentFrame.jsx";
import LivePreview from "./LivePreview.jsx";
import { sampleIssue } from "./SourceEditor.jsx";

// Preview always starts with a fresh document, independent of chat and post drafts.
export function sample(source, kind = source.kind, fields = readFields(source)) {
  const html = kind === "Modifier" ? t("Example") : "";
  const problem = schemaError(fields);
  return {
    template: { ...source, kind, fields: problem ? [] : fields },
    snapshot: { source: { html, css: "", js: "" }, range: { from: 0, to: html.length } },
    issue: problem ? { message: problem } : referenceIssue(source, fields),
  };
}

function Uniform({ field, value, change }) {
  const { type, label, min, max, step } = field;
  if (isMedia(type)) return <FilePicker field={field} value={value} change={change} />;
  const number = isNumeric(type);
  const slider = number && field.control === "range";
  return (
    <label className="uniform">
      <span>
        {label}
        {slider && <output>{value}</output>}
      </span>
      {type === "Enum" ? (
        <select value={value} onChange={(event) => change(event.target.value)}>
          {field.options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      ) : type === "Boolean" ? (
        <input type="checkbox" checked={value} onChange={(event) => change(event.target.checked)} />
      ) : (
        <input
          type={number ? field.control : type === "Color" ? "color" : "text"}
          min={min}
          max={max}
          step={step ?? (number ? (type === "Integer" ? 1 : "any") : undefined)}
          value={value}
          maxLength={2000}
          onChange={(event) =>
            change(number && event.target.value !== "" ? event.target.valueAsNumber : event.target.value)
          }
        />
      )}
    </label>
  );
}

// Preview and release both check an expanded copy. Template syntax is not valid JS or CSS yet.
export function prepareTemplate({ template, snapshot, issue, apply }, overrides = {}, id) {
  if (issue) return { error: issue };
  if (!apply && !template.html.trim() && !template.js.trim()) return {};
  const values = Object.fromEntries(
    template.fields.map(({ name, initial }) => [
      name,
      Object.hasOwn(overrides, name) ? overrides[name] : initial,
    ]),
  );
  try {
    const insertion = applyTemplate(snapshot.source, snapshot.range, template, values, id);
    createDocument(insertion.source);
    const error = !apply && sampleIssue(insertion.source);
    return error ? { error } : insertion;
  } catch (error) {
    return { error };
  }
}

function PluginPreview({ result }) {
  const [runtime, setRuntime] = useState(null);
  const checked = useMemo(() => {
    if (!result.source) return null;
    return { source: result.source, id: crypto.randomUUID() };
  }, [result]);
  const issue = result.error ?? (runtime?.id === checked?.id ? runtime : null);
  return (
    <LivePreview
      key={!checked && !issue ? "empty" : "preview"}
      checked={checked}
      issue={issue}
      onError={setRuntime}
    />
  );
}

export default function TemplateSettings({ template, snapshot, currentSnapshot, apply, back, issue }) {
  const [overrides, setOverrides] = useState(() => template.prefill ?? {});
  const [id] = useState(() => insertionId(snapshot.source));
  const result = useMemo(
    () => prepareTemplate({ template, snapshot, issue, apply }, overrides, id),
    [snapshot, template, overrides, id, apply, issue, locale],
  );

  return (
    <>
      {apply ? (
        <div className="template-sample">
          {result.error ? (
            <p role="status">{result.error.message}</p>
          ) : (
            <DocumentFrame key={JSON.stringify(result.source)} source={result.source} title={t("Sample")} />
          )}
        </div>
      ) : (
        <PluginPreview result={result} />
      )}
      <div className="template-options">
        {!apply && template.fields.length > 0 && <h3>{t("Parameters")}</h3>}
        {template.fields.map((field) => (
          <Uniform
            key={field.name}
            field={field}
            value={Object.hasOwn(overrides, field.name) ? overrides[field.name] : field.initial}
            change={(value) => setOverrides((prev) => ({ ...prev, [field.name]: value }))}
          />
        ))}
        {apply && (
          <div className="template-actions">
            <button type="button" className="btn btn-outline" onClick={back}>
              {t("Cancel")}
            </button>
            <button
              type="button"
              className="btn"
              disabled={!!result.error}
              onClick={() => {
                // A CodeMirror update can precede the corresponding React render.
                const latest = prepareTemplate({ template, snapshot: currentSnapshot(), apply }, overrides, id);
                if (!latest.error) apply(latest);
              }}
            >
              {t("Apply")}
            </button>
          </div>
        )}
      </div>
    </>
  );
}
