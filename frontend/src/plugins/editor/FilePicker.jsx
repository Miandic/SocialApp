import { useState } from "react";
import { t } from "../../shared/i18n.js";
import { fileError, fileFilter } from "../uniforms.js";
import { localMedia, mediaToken } from "../media/resources.js";

export default function FilePicker({ field, value, change, assets = false }) {
  const [error, setError] = useState("");
  const entries = value ?? [];
  function choose(event) {
    const files = Array.from(event.target.files);
    event.target.value = "";
    if (!files.length) return;
    try {
      const next = [...(field.multiple ? entries : []), ...files.map(localMedia)];
      const message = fileError(field, next);
      setError(message);
      if (!message) change(next);
    } catch (problem) {
      setError(problem.message);
    }
  }
  return (
    <div className="uniform media-picker">
      <strong>{field.label}{field.required && " *"}</strong>
      {assets && <small>{t("Files become public on release. Paste a file reference into your code.")}</small>}
      {entries.map((entry) => (
        <div className="picker-file" key={entry.ref}>
          <div>
            <span title={entry.name}>{entry.name}</span>
            {assets && (
              <input aria-label={entry.name} readOnly value={mediaToken(entry)}
                onFocus={(event) => event.target.select()} />
            )}
          </div>
          <button type="button" className="plugin-icon" aria-label={t("Remove {name}", { name: entry.name })}
            onClick={() => {
              setError("");
              change(entries.filter((item) => item !== entry));
            }}>×</button>
        </div>
      ))}
      {(!field.multiple || entries.length < field.maxCount) && (
        <label className="media-choose library-link">
          {field.multiple ? t("Choose files") : t("Choose file")}
          <input type="file" aria-label={field.label} multiple={field.multiple}
            accept={field.accept || fileFilter(field.type) || undefined} onChange={choose} />
        </label>
      )}
      {error && <small role="alert" className="plugin-error">{error}</small>}
    </div>
  );
}
