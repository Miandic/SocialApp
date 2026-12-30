import { t } from "../shared/i18n.js";
import { expand } from "./expand.js";
import { scopeInsertion } from "./scope/insertion.js";
import { fileError, isMedia, readFields, referenceIssue, schemaError, validValue } from "./uniforms.js";
import { readAssets, referencedMedia } from "./media/resources.js";

export function describeTemplate(template) {
  const fields = readFields(template);
  const error = schemaError(fields);
  if (error) throw new Error(error);
  return { ...template, fields };
}

export function insertionId(source) {
  let id;
  do {
    id = "p-" + crypto.randomUUID().slice(0, 8);
  } while (source.html.includes(id) || source.css.includes(id) || source.js.includes(id));
  return id;
}

export function renderTemplate(template, values, { id, selection = "", markText }) {
  const issue = referenceIssue(template, template.fields);
  if (issue) throw new Error(issue.message);
  const missing = template.fields.find((field) => !validValue(field, values[field.name]));
  if (missing) {
    const files = values[missing.name] ?? [];
    const error = isMedia(missing.type) && Array.isArray(files) && fileError(missing, files);
    throw new Error(error || t("Check the “{label}” field", { label: missing.label }));
  }
  const result = scopeInsertion(expand(template, values, { id, selection, markText }), id);
  const assets = template.assets ?? readAssets(template.resources ?? []);
  const picked = template.fields.filter((field) => isMedia(field.type)).flatMap(({ name }) => values[name] ?? []);
  const media = referencedMedia({ ...result, media: [...assets, ...picked] });
  if (media.length) result.media = media;
  return result;
}

export function applyTemplate(source, range, template, values, id = insertionId(source)) {
  const { from, to } = range;
  const selected = source.html.slice(from, to);
  if (template.kind === "Modifier" && !selected.trim()) throw new Error(t("Select a fragment in the HTML tab"));
  // A modifier owns its wrapper, never the existing nodes inside the selection.
  const slot = selected ? crypto.randomUUID() : "";
  const insert = renderTemplate(template, values, { id, selection: slot });
  if (slot) insert.html = insert.html.replaceAll(slot, () => selected);
  const end = template.kind === "Modifier" ? to : from;
  const append = (current, added) => (added ? [current, added].filter(Boolean).join("\n\n") : current);
  const media = new Map((source.media ?? []).map((entry) => [entry.ref, entry]));
  for (const entry of insert.media ?? []) {
    if (!media.has(entry.ref)) media.set(entry.ref, entry);
  }
  return {
    source: {
      html: source.html.slice(0, from) + insert.html + source.html.slice(end),
      css: append(source.css, insert.css),
      js: append(source.js, insert.js),
      ...(media.size ? { media: [...media.values()] } : {}),
    },
    cursor: from + insert.html.length,
  };
}
