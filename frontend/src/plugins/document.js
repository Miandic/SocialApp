import { t } from "../shared/i18n.js";
export const MAX_BYTES = 64 * 1024;
const VERSION = 1;
const encoder = new TextEncoder();
export const emptySource = { html: "", css: "", js: "" };

export function escapeText(text) {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;")
    .replaceAll("\n", "<br>");
}

// Count Unicode code points like the posts API. Never split a surrogate pair.
function truncatePreview(text) {
  return Array.from(text).slice(0, 180).join("");
}

// Never load user markup into the host DOM, even to produce the chat list.
export function summary(html) {
  return truncatePreview(
    html
      .replace(/<[^<>]*>/g, " ")
      .replaceAll("&lt;", "<")
      .replaceAll("&gt;", ">")
      .replaceAll("&quot;", '"')
      .replaceAll("&#39;", "'")
      .replaceAll("&amp;", "&")
      .replace(/\s+/g, " ")
      .trim(),
  ) || "Интерактивный документ";
}

export function createDocument({ html, css, js }) {
  if (!html.trim() && !js.trim()) throw new Error(t("Add HTML or JavaScript"));
  if ([html, css, js].some((part) => part.includes("\0")))
    throw new Error(t("The document contains an invalid null character"));
  const limit = t("Document size limit is 64 KB");
  if (html.length + css.length + js.length > MAX_BYTES) throw new Error(limit);
  const doc = { version: VERSION, html, css, js, preview: summary(html) };
  if (encoder.encode(JSON.stringify(doc)).length > MAX_BYTES) throw new Error(limit);
  return doc;
}

// Chat history carries JSON strings, the posts API returns the parsed object.
export function readDocument(content) {
  if (content == null) return null;
  try {
    const serialized = typeof content === "string" ? content : JSON.stringify(content);
    if (serialized.length > MAX_BYTES || encoder.encode(serialized).length > MAX_BYTES) return null;
    const doc = typeof content === "string" ? JSON.parse(content) : content;
    if (
      doc?.version !== VERSION ||
      !["html", "css", "js", "preview"].every((k) => typeof doc[k] === "string")
    )
      return null;
    return { html: doc.html, css: doc.css, js: doc.js, preview: truncatePreview(doc.preview) };
  } catch {
    return null;
  }
}
