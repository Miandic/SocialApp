import { emojiUrl, shortcodes, splitEmoji } from "../shared/emoji.js";
import { GOOGLE_FONTS, loadGoogleFont, sizes } from "../chat/content/styles.js";

// The browser owns only the children of the contenteditable field. Never copy
// arbitrary HTML from the clipboard or editor into the serialized message.
function draftSpans(root) {
  const spans = [];
  function visit(node, inherited) {
    if (node.nodeType === Node.TEXT_NODE || node.nodeName === "IMG" || node.nodeName === "BR") {
      const t = node.nodeName === "BR" ? "\n" : node.alt || node.textContent;
      if (!t) return;
      const s = inherited.length > 1 ? inherited : (inherited[0] ?? null);
      const previous = spans.at(-1);
      if (previous && !s && !previous.s) previous.t += t;
      else spans.push({ t, s });
      return;
    }
    const style = node.dataset?.style;
    const styles = style ? [...inherited, style] : inherited;
    // Chromium inserts block siblings when pasting plain text with line breaks.
    node.childNodes.forEach((child) => {
      if (child.previousSibling && (child.nodeName === "DIV" || child.nodeName === "P")) {
        spans.push({ t: "\n", s: null });
      }
      if (child.nodeName === "DIV" && child.childNodes.length === 1 && child.firstChild.nodeName === "BR") return;
      visit(child, styles);
    });
  }
  visit(root, []);
  return spans;
}

export function plainText(root) {
  return draftSpans(root)
    .map((span) => span.t)
    .join("");
}

export function serializeDraft(root) {
  const spans = draftSpans(root);
  return spans.some((span) => span.t.trim()) ? JSON.stringify(spans) : null;
}

export function selectionIn(root) {
  const selection = window.getSelection();
  if (!selection?.rangeCount) return null;
  const range = selection.getRangeAt(0);
  return root?.contains(range.commonAncestorContainer) ? range.cloneRange() : null;
}

function after(node) {
  const range = document.createRange();
  range.setStartAfter(node);
  range.collapse(true);
  const selection = window.getSelection();
  selection.removeAllRanges();
  selection.addRange(range);
}

function image(symbol) {
  const img = document.createElement("img");
  img.alt = symbol;
  img.src = emojiUrl(symbol);
  img.className = "emoji";
  img.draggable = false;
  return img;
}

export function insertEmoji(root, symbol, saved) {
  // The range saved on blur is only a fallback when focus moves to emoji search.
  const range = selectionIn(root) ?? saved;
  root.focus();
  const img = image(symbol);
  if (range && root.contains(range.commonAncestorContainer)) {
    range.deleteContents();
    range.insertNode(img);
  } else {
    root.append(img);
  }
  after(img);
}

export function convertEmoji(root) {
  const range = selectionIn(root);
  if (!range?.collapsed || range.startContainer.nodeType !== Node.TEXT_NODE) return null;
  const node = range.startContainer;
  const before = node.data.slice(0, range.startOffset);
  const match = before.match(/:(\w+):$/);
  if (match && shortcodes[match[1]]) {
    const img = image(shortcodes[match[1]]);
    range.setStart(node, range.endOffset - match[0].length);
    range.deleteContents();
    range.insertNode(img);
    after(img);
    return { img, original: match[0] };
  }
  const parts = splitEmoji(before);
  if (parts.length > 1) {
    const replacement = parts.map((part, i) => (i % 2 ? image(part) : document.createTextNode(part)));
    const tail = node.data.slice(range.startOffset);
    node.replaceWith(...replacement, tail);
    after(replacement.at(-1));
  }
  return null;
}

export function undoShortcode(root, conversion) {
  if (!conversion || !root.contains(conversion.img)) return false;
  const previous = document.createTextNode(conversion.original);
  conversion.img.replaceWith(previous);
  after(previous);
  return true;
}

function unwrapSelection(root, node) {
  while (node.parentNode !== root) {
    const parent = node.parentNode;
    const suffix = parent.cloneNode(false);
    while (node.nextSibling) suffix.append(node.nextSibling);
    parent.after(node, suffix);
    if (!parent.hasChildNodes()) parent.remove();
    if (!suffix.hasChildNodes()) suffix.remove();
  }
}

export function applyFormat(root, range, format) {
  if (!range || range.collapsed || !root.contains(range.commonAncestorContainer)) return;
  const node = document.createElement(format === "bold" ? "strong" : "span");
  node.append(range.extractContents());
  range.insertNode(node);

  if (format === "clear") {
    node
      .querySelectorAll("[data-style],strong,b,s,code")
      .forEach((child) => child.replaceWith(...child.childNodes));
    unwrapSelection(root, node);
  } else {
    node.dataset.style = format;
    const [kind, value] = format.split(":");
    if (kind === "color") node.style.color = value;
    if (kind === "font") {
      loadGoogleFont(value);
      node.style.fontFamily = "'" + value + "', sans-serif";
    }
    if (kind === "size") {
      node
        .querySelectorAll('[data-style^="size:"]')
        .forEach((child) => child.replaceWith(...child.childNodes));
      node.style.fontSize = sizes[value];
    }
  }
  root.querySelectorAll("[data-style]:empty").forEach((empty) => empty.remove());
  root.focus();
  after(node);
  if (format === "clear") node.replaceWith(...node.childNodes);
}
