import { t } from "../../shared/i18n.js";
import { createDocument, emptySource, escapeText } from "../document.js";
import { describeTemplate, insertionId, renderTemplate } from "../templates.js";
import { sampleIssue } from "./SourceEditor.jsx";
import { tabs } from "./SourceTabs.jsx";

function quickSource(plugin, text, markText) {
  if (!text) return emptySource;
  if (!plugin) return { ...emptySource, html: escapeText(text) };
  const template = describeTemplate(plugin);
  const [field] = template.fields;
  if (template.fields.length !== 1 || field.type !== "String" || template.kind === "Modifier")
    throw new Error(t("This plugin does not support quick input"));
  return renderTemplate(template, { [field.name]: text }, { id: insertionId(emptySource), markText });
}

export function prepareQuickInput(plugin, text, range) {
  if (range) return quickDraft(plugin, text, range);
  const source = quickSource(plugin, text);
  const document = createDocument(source);
  const issue = sampleIssue(source);
  if (issue) throw new Error(`${tabs[issue.tab]} (${issue.line}, ${issue.column}) — ${issue.message}`);
  return document;
}

// Mark only HTML text during expansion. Scoping can change offsets even
// inside the selection (for example by adding attributes to line breaks).
function quickDraft(plugin, text, range) {
  if (!plugin || !text) return { source: quickSource(plugin, text), range };
  const marker = crypto.randomUUID();
  const { from: start, to: end } = range;
  const source = quickSource(plugin, text, (escaped) =>
    escaped.slice(0, start) + marker + escaped.slice(start, end) + marker + escaped.slice(end),
  );
  const { html } = source;
  const from = html.indexOf(marker);
  if (from < 0) return { source, range: { from: html.length, to: html.length } };
  const to = html.indexOf(marker, from + marker.length) - marker.length;
  source.html = html.replaceAll(marker, "");
  return { source, range: { from, to } };
}
