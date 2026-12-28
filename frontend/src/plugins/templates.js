import { t } from "../shared/i18n.js";
import { expand } from "./expand.js";
import { scopeInsertion } from "./scope/insertion.js";
import { readFields, referenceIssue, schemaError, validValue } from "./uniforms.js";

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
  if (missing) throw new Error(t("Check the “{label}” field", { label: missing.label }));
  return scopeInsertion(expand(template, values, { id, selection, markText }), id);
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
  return {
    source: {
      html: source.html.slice(0, from) + insert.html + source.html.slice(end),
      css: append(source.css, insert.css),
      js: append(source.js, insert.js),
    },
    cursor: from + insert.html.length,
  };
}
