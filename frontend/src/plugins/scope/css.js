import { parser } from "@lezer/css";
import { editsFor, owner } from "./names.js";

function unescapeIdentifier(token) {
  return token.replace(/\\(?:([0-9a-f]{1,6})\s?|(.))/gi, (_, hex, char) => {
    if (!hex) return char;
    const point = parseInt(hex, 16);
    return point && point <= 0x10ffff ? String.fromCodePoint(point) : "\uFFFD";
  });
}

// Preserve the author's CSS escapes. Only the generated prefix needs to be inserted.
function rename(names, token) {
  const decoded = unescapeIdentifier(token);
  const next = names.qualify(decoded);
  return next === decoded ? token : next.slice(0, -decoded.length) + token;
}

// A bare tag, attribute or pseudo-class must also match only this insertion.
// Insert the guard before a pseudo-element, and only on the target of a combinator.
function guardTarget(selector, names, edits, text) {
  let node = selector;
  let at = node.to;
  while (node) {
    if (node.name === "IdSelector" || node.name === "ClassSelector") return;
    if (node.name === "AttributeSelector") {
      const attr = node.getChild("AttributeName");
      if (attr && text(attr) === owner) return;
    }
    if (node.name === "PseudoClassSelector") {
      const pseudo = node.getChild("::");
      if (pseudo) at = pseudo.from;
    }
    node = /^(Descendant|Sibling|Child)Selector$/.test(node.name) ? node.lastChild : node.firstChild;
  }
  edits.add(at, at, () => `:where([${owner}|="${names.instance}"])`);
}

export function scopeCSS(css, names, guard = true) {
  if (!css) return css;
  const edits = editsFor(css);
  const text = (node) => css.slice(node.from, node.to);
  parser.parse(css).iterate({
    enter({ name, node, from, to }) {
      if (guard && name.endsWith("Selector") && node.parent?.name === "RuleSet") {
        guardTarget(node, names, edits, text);
      }
      if (name === "IdName") {
        edits.add(from + 1, to, (token) => rename(names, token));
      } else if (name === "ClassName") {
        edits.add(from, to, (token) => rename(names, token));
      } else if (name === "AttributeSelector") {
        const attr = node.getChild("AttributeName");
        const op = node.getChild("MatchOp");
        const value = node.getChild("StringLiteral") ?? node.getChild("ValueName");
        if (!attr || !op || !value || !["=", "~=", "|=", "^="].includes(text(op))) return;
        const quote = value.name === "StringLiteral" ? 1 : 0;
        edits.add(value.from + quote, value.to - quote, (raw) =>
          names.attribute(text(attr).toLowerCase(), raw),
        );
      } else if (name === "CallLiteral") {
        const tag = node.getChild("CallTag");
        const arg = node.getChild("StringLiteral") ?? node.getChild("ParenthesizedContent");
        if (!tag || text(tag).toLowerCase() !== "url" || !arg) return;
        edits.add(arg.from, arg.to, (raw) =>
          raw.replace(
            /^(\s*["']?#)([^"'\s]+)(["']?\s*)$/,
            (_, start, id, end) => start + rename(names, id) + end,
          ),
        );
      }
    },
  });
  return edits.render();
}

export function scopeSelector(selector, names) {
  return scopeCSS(selector + "{}", names).slice(0, -2);
}

const presentation = new Set([
  "fill",
  "stroke",
  "clip-path",
  "mask",
  "filter",
  "marker-start",
  "marker-mid",
  "marker-end",
  "cursor",
]);

export function scopeAttribute(attribute, value, names) {
  if (attribute === "style") return scopeCSS("x{" + value + "}", names, false).slice(2, -1);
  if (presentation.has(attribute)) {
    return scopeCSS("x{a:" + value + "}", names, false).slice(4, -1);
  }
  return names.attribute(attribute, value);
}
