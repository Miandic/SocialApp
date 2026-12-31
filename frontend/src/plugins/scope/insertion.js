import { htmlLanguage } from "@codemirror/lang-html";
import { decodeHTMLAttribute, escapeAttribute } from "entities";
import { scopeAttribute, scopeCSS } from "./css.js";
import { editsFor, localNames, owner } from "./names.js";

export function readAttribute(node, text) {
  const key = node.getChild("AttributeName");
  const token = node.getChild("AttributeValue") ?? node.getChild("UnquotedAttributeValue");
  if (!key || !token) return null;
  const raw = text(token);
  const quoted = token.name === "AttributeValue";
  const value = decodeHTMLAttribute(quoted ? raw.slice(1, -1) : raw);
  return { node, attribute: text(key).toLowerCase(), token, raw, quoted, value };
}

// Parse only the template. The selected fragment of the message is substituted afterwards.
function scopeHTML(html, names, handlers) {
  const edits = editsFor(html);
  const text = (node) => html.slice(node.from, node.to);
  htmlLanguage.parser.parse(html).iterate({
    enter({ name, node, from, to }) {
      if (name === "StyleSheet" || name === "StyleText") {
        edits.add(from, to, (css) => scopeCSS(css, names));
        return false;
      }
      if (name !== "OpenTag" && name !== "SelfClosingTag") return;
      const tag = node.getChild("TagName");
      if (!tag) return false;
      const fields = node
        .getChildren("Attribute")
        .map((attr) => readAttribute(attr, text))
        .filter(Boolean);
      const extras = [];
      if (!fields.some((field) => field.attribute === owner)) extras.push(`${owner}="${names.instance}"`);
      const id = fields.find((field) => field.attribute === "id");
      let target = id?.value;
      for (const { node: attr, attribute, token, raw, quoted, value } of fields) {
        if (!value) continue;
        if (/^on[a-z]+$/.test(attribute)) {
          // Keep the handler body verbatim in the same closure as the plugin script.
          if (!target) {
            target = "event-" + crypto.randomUUID();
            const actual = names.qualify(target);
            if (id) edits.add(id.token.from, id.token.to, () => JSON.stringify(actual));
            else extras.push(`id="${actual}"`);
          }
          edits.add(html[attr.from - 1] === " " ? attr.from - 1 : attr.from, attr.to, () => "");
          handlers.push(
            `plugin.getElementById(${JSON.stringify(target)}).${attribute} = function(event) {\n${value}\n};`,
          );
          continue;
        }
        const next = scopeAttribute(attribute, value, names);
        if (next === value) continue;
        edits.add(token.from, token.to, () => {
          if (!quoted && !/[\s"'`=<>]/.test(next)) return escapeAttribute(next);
          if (raw.startsWith("'")) return "'" + escapeAttribute(next).replaceAll("'", "&#39;") + "'";
          return '"' + escapeAttribute(next) + '"';
        });
      }
      if (extras.length) edits.add(tag.to, tag.to, () => " " + extras.join(" "));
      return false;
    },
  });
  return edits.render();
}

export function scopeInsertion(source, instance) {
  const names = localNames(instance);
  const handlers = [];
  const html = scopeHTML(source.html, names, handlers);
  const css = scopeCSS(source.css, names);
  const body = [...handlers, source.js].filter(Boolean).join("\n");
  const js = body.trim() ? `;plugin.run(${JSON.stringify(instance)}, (plugin) => {\n${body}\n});` : "";
  return { html, css, js };
}
