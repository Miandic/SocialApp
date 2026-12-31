import { t } from "../../shared/i18n.js";
import { readDocument } from "../../plugins/document.js";

// Wire data is untrusted. Unknown formats must still be readable as plain text.
function isAttachment(value) {
  return (
    typeof value?.url === "string" &&
    /^(https?:\/\/|\/(?!\/))/i.test(value.url) &&
    (value.w == null || Number.isFinite(value.w)) &&
    (value.h == null || Number.isFinite(value.h)) &&
    (value.size == null || Number.isFinite(value.size)) &&
    (value.name == null || typeof value.name === "string") &&
    (value.mime == null || typeof value.mime === "string") &&
    (!value.thumb ||
      (typeof value.thumb === "string" &&
        /^data:image\/(jpeg|png|webp);base64,[a-z0-9+/=]+$/i.test(value.thumb)))
  );
}

export function parseContent(content) {
  try {
    const data = JSON.parse(content);
    if (Array.isArray(data) && data.every((span) => typeof span?.t === "string")) {
      return {
        kind: "text",
        spans: data.map(({ t, s }) => ({
          text: t,
          styles: (Array.isArray(s) ? s : [s]).filter((style) => typeof style === "string"),
        })),
      };
    }
    if (
      data?._type === "gallery" &&
      Array.isArray(data.items) &&
      data.items.length &&
      data.items.every(isAttachment)
    ) {
      return {
        kind: "gallery",
        items: data.items,
        caption: typeof data.caption === "string" ? data.caption : "",
      };
    }
    if (data?._type === "media" && isAttachment(data)) return { kind: "media", items: [data] };
    if (data?._type === "file" && isAttachment(data)) return { kind: "file", file: data };
  } catch {
    /* Older clients also sent plain strings. */
  }
  return { kind: "text", spans: [{ text: String(content ?? ""), styles: [] }] };
}

export function previewText(content, type, chatId) {
  if (type === "interactive") return readDocument(content, chatId)?.preview || t("Interactive message");
  const value = parseContent(content);
  switch (value.kind) {
    case "text":
      return value.spans.map((span) => span.text).join("");
    case "media":
      return value.items[0].mime?.startsWith("video/") ? t("🎥 Video") : t("🖼️ Photo");
    case "file":
      return "📎 " + (value.file.name || t("File"));
    case "gallery": {
      const caption = value.caption && parseContent(value.caption);
      const text = caption?.spans?.map((span) => span.text).join("");
      const label = value.items.length > 1 ? "🖼️ " + t("{count} photos", { count: value.items.length }) : t("🖼️ Photo");
      return text ? text + " [" + label + "]" : label;
    }
  }
}
