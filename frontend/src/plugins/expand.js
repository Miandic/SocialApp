import { t } from "../shared/i18n.js";
import { htmlLanguage } from "@codemirror/lang-html";
import { parser as cssParser } from "@lezer/css";
import { tokenizer } from "acorn";
import { escapeAttribute } from "entities";
import { escapeText } from "./document.js";
import { isMedia, tokenPattern } from "./uniforms.js";
import { mediaToken } from "./media/resources.js";

// Keep the original offsets while finding quoted strings in a template.
function mask(source) {
  return source.replace(tokenPattern, (token) => "x".repeat(token.length));
}

function jsRenderer(source) {
  const tokens = tokenizer(mask(source), { ecmaVersion: "latest" });
  let token = tokens.getToken();
  return (value, type, at, length) => {
    while (token.end <= at && token.type.label !== "eof") token = tokens.getToken();
    if (token.start > at || token.end < at + length || token.type.label === "regexp")
      throw new Error(t("A JavaScript parameter must be a value or part of a string."));
    if (token.type.label === "string" || token.type.label === "template") {
      // Unicode escapes work inside single, double and backtick quotes, including literal dollar signs.
      if (source[at - 1] === "\\") throw new Error(t("Remove the backslash before the parameter."));
      return String(value).replace(
        /[\x00-\x1f\\'"\x60$<\u2028\u2029]/g,
        (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"),
      );
    }
    if (token.start !== at || token.end !== at + length)
      throw new Error(t("Use the JavaScript parameter as a standalone value."));
    if (typeof value === "number" && value < 0) return "(" + value + ")";
    return JSON.stringify(value).replaceAll("<", "\\u003c");
  };
}

function cssValue(value, type, quoted) {
  if (!quoted && type !== "String" && !isMedia(type) && (type !== "Enum" || /^-?[a-zA-Z_][\w-]*$/.test(value)))
    return String(value);
  const text = String(value).replace(/[\x00-\x1f\\"'</]/g, (c) => "\\" + c.charCodeAt(0).toString(16) + " ");
  return quoted ? text : '"' + text + '"';
}

function cssRenderer(source) {
  const tree = cssParser.parse(mask(source));
  return (value, type, at) => {
    if (source[at - 1] === "\\") throw new Error(t("Remove the backslash before the parameter."));
    return cssValue(value, type, tree.resolveInner(at, 1).name === "StringLiteral");
  };
}

function htmlRenderer(source, markText) {
  const tree = htmlLanguage.parser.parse(mask(source));
  return (value, type, at) => {
    const node = tree.resolve(at, 1);
    if (node.name === "Text") {
      const text = escapeText(String(value));
      return markText ? markText(text) : text;
    }
    if (node.name !== "AttributeValue" && node.name !== "UnquotedAttributeValue") {
      // A style element is parsed as a nested CSS document.
      const inner = tree.resolveInner(at, 1);
      for (let parent = inner; parent; parent = parent.parent) {
        if (parent.name === "StyleSheet") return cssValue(value, type, inner.name === "StringLiteral");
      }
      throw new Error(t("Insert the parameter in text or an HTML attribute value."));
    }
    const key = node.parent.getChild("AttributeName");
    const name = source.slice(key.from, key.to).toLowerCase();
    if (
      /^(on|srcdoc$)/.test(name) ||
      (/^(href|xlink:href|src|action|formaction|data)$/.test(name) && ["String", "Enum"].includes(type))
    )
      throw new Error(t("A parameter cannot be inserted into the {name} attribute.", { name }));
    // A validated media reference is safe in either url(media:…) or url('media:…').
    const text = name === "style" && !isMedia(type) ? cssValue(value, type, false) : String(value);
    const escaped = escapeAttribute(text)
      .replaceAll("'", "&#39;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;");
    return node.name === "UnquotedAttributeValue"
      ? escaped.replace(/[\s=\x60]/g, (c) => "&#" + c.charCodeAt(0) + ";")
      : escaped;
  };
}

export function expand(template, values, { id, selection, markText }) {
  const types = new Map(template.fields.map((field) => [field.name, field.type]));
  function render(input, renderer) {
    if (!input?.includes("{{")) return input ?? "";
    const format = renderer(input);
    return input.replace(tokenPattern, (original, name, at) => {
      if (name === "selection") return selection;
      if (name === "id") return renderer === jsRenderer ? format(id, "id", at, original.length) : id;
      const type = types.get(name);
      const value = isMedia(type) ? (values[name] ?? []).map(mediaToken).join(" ") : values[name];
      return format(value, type, at, original.length);
    });
  }
  return {
    html: render(template.html, (html) => htmlRenderer(html, markText)),
    css: render(template.css, cssRenderer),
    js: render(template.js, jsRenderer),
  };
}
