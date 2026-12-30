import {
  autocompletion,
  closeBrackets,
  CompletionContext,
  insertCompletionText,
  pickedCompletion,
} from "@codemirror/autocomplete";
import { bracketMatching, ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import { cssCompletionSource, cssLanguage } from "@codemirror/lang-css";
import { EditorState } from "@codemirror/state";
import { tooltips } from "@codemirror/view";
import { readAttribute } from "../scope/insertion.js";
import { localNames, owner } from "../scope/names.js";
import { serviceTokens, starterFields } from "../uniforms.js";
import { t } from "../../shared/i18n.js";

const starterLabels = {
  text: "Text", color: "Color", speed: "Speed", height: "Amplitude", align: "Alignment", stars: "Stars",
};

function insertToken(view, option, from, to) {
  // CSS and JavaScript may already have paired one or both opening braces.
  const closing = from === to ? "" : view.state.sliceDoc(to, to + 2).match(/^\}{0,2}/)[0];
  view.dispatch({
    ...insertCompletionText(view.state, option.label, from, to + closing.length),
    annotations: pickedCompletion.of(option),
  });
}

function templateOptions(tab, fields = starterFields) {
  return [...serviceTokens, ...fields]
    .filter((token) => !token.htmlOnly || tab === "html")
    .map(({ name, label, type, options }) => ({
      label: "{{" + name + "}}",
      detail: !type ? t(label) : fields === starterFields ? t(starterLabels[name]) : label,
      info: options?.map((option) => option.label).join(", ") || (type && t(type)),
      type: "variable",
      apply: insertToken,
    }));
}

function cssSelector(context) {
  const match = context.matchBefore(/[.#][\p{L}\p{N}_-]*$/u);
  if (!match) return null;
  // A hash in a property value usually starts a color, not an id selector.
  const node = syntaxTree(context.state).resolveInner(match.from + 1, -1);
  if (
    ["Declaration", "StringLiteral", "Comment", "NumberLiteral"].some(
      (name) => node.name === name || node.parent?.name === name,
    )
  )
    return null;
  return match;
}

// Read the syntax tree, never instantiate the user's markup in the host document.
function selectors(state, prefix, instance, raw = false) {
  const values = new Set();
  const text = node => state.sliceDoc(node.from, node.to);
  const tree = ensureSyntaxTree(state, state.doc.length, 20) ?? syntaxTree(state);
  tree.iterate({
    enter(node) {
      if (node.name !== "OpenTag" && node.name !== "SelfClosingTag") return;
      const attributes = new Map();
      for (const attr of node.node.getChildren("Attribute")) {
        const field = readAttribute(attr, text);
        if (field) attributes.set(field.attribute, field.value);
      }
      if (instance && attributes.get(owner) !== instance) return false;
      for (const [attr, marker] of [["id", "#"], ["class", "."]]) {
        if (prefix && marker !== prefix) continue;
        for (let word of attributes.get(attr)?.split(/\s+/) ?? []) {
          if (instance && word.startsWith(instance + "-")) word = word.slice(instance.length + 1);
          if (word && !word.includes("{{")) values.add(raw ? word : marker + CSS.escape(word));
        }
      }
      return false;
    },
  });
  return [...values].map((label) => ({ label, detail: "HTML", type: "class", boost: 10 }));
}

function methodCall(state, args) {
  const member = args.prevSibling;
  const property = member?.getChild("PropertyName");
  if (!property) return {};
  const object = member.firstChild;
  return {
    receiver: state.sliceDoc(object.from, object.to),
    method: state.sliceDoc(property.from, property.to),
  };
}

// Only the callback parameter has local names. Native DOM calls still take qualified IDs.
function instanceAt(state, node, receiver) {
  const callbacks = [];
  for (let current = node.parent; current; current = current.parent) {
    if (current.parent?.name === "ArgList" && current.getChild("ParamList")) callbacks.unshift(current);
  }
  const bindings = new Map([["plugin", null]]);
  for (const callback of callbacks) {
    const args = callback.parent;
    const call = methodCall(state, args);
    if (call.method !== "run" || !bindings.has(call.receiver)) continue;
    const key = args.firstChild?.nextSibling;
    const parameter = callback.getChild("ParamList").getChild("VariableDefinition");
    if (key?.name !== "String" || !parameter) continue;
    const scope = localNames(state.sliceDoc(key.from + 1, key.to - 1), bindings.get(call.receiver));
    bindings.set(state.sliceDoc(parameter.from, parameter.to), scope);
  }
  return bindings.get(receiver)?.instance;
}

function scriptString(context, getHtml) {
  const { state, pos } = context;
  const node = syntaxTree(state).resolveInner(pos, -1);
  if (!["String", "TemplateString"].includes(node.name)) return null;
  const args = node.parent;
  if (args?.name !== "ArgList" || node.prevSibling?.name !== "(") return null;
  const { method, receiver } = methodCall(state, args);
  const from = node.from + 1;
  const text = state.sliceDoc(from, pos);
  const quote = state.sliceDoc(node.from, from);
  if (text.endsWith(quote)) return null;
  if (receiver?.endsWith(".media") && ["info", "blob", "url", "download"].includes(method)) {
    const refs = new Set(getHtml().doc.toString().match(/media:[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}/gi));
    if (refs.size) return {
      from,
      options: Array.from(refs, label => ({ label, detail: "HTML", type: "constant" })),
      validFor: /^[\w:-]*$/,
    };
  }
  const instance = instanceAt(state, args, receiver);
  function names(prefix, raw) {
    return selectors(getHtml(), prefix, instance, raw).map(option => {
      // Preserve CSS escapes through the surrounding JavaScript string.
      let apply = option.label.replaceAll("\\", "\\\\").replaceAll(quote, "\\" + quote);
      if (quote === "`") apply = apply.replaceAll("${", "\\${");
      return { ...option, apply };
    });
  }
  if (method === "id" || method === "getElementById" || method === "className") {
    const classes = method === "className";
    return {
      from: classes ? pos - text.match(/\S*$/)[0].length : from,
      options: names(classes ? "." : "#", true),
      validFor: /^[\p{L}\p{N}_-]*$/u,
    };
  }
  if (!["addCSS", "querySelector", "querySelectorAll", "setHTML"].includes(method)) return null;
  const match = text.match(/[.#][\p{L}\p{N}_-]*$/u);
  if (method === "addCSS") {
    const embedded = EditorState.create({ doc: text, extensions: cssLanguage });
    const css = new CompletionContext(embedded, text.length, context.explicit);
    if (!cssSelector(css)) {
      const result = cssCompletionSource(css);
      if (result) return { ...result, from: from + result.from };
      if (text.trim()) return null;
    }
  }
  return {
    from: match ? from + match.index : pos,
    options: names(match?.[0][0]),
    validFor: /^[.#][\p{L}\p{N}_-]*$/u,
  };
}

export function completionExtensions(tab, getHtml, extraSources = [], getFields = () => starterFields) {
  function complete(context) {
    const token = context.matchBefore(/\{\{\w*$/);
    if (token) return { from: token.from, options: templateOptions(tab, getFields()), validFor: /^\{\{\w*$/ };

    if (tab === "js") {
      const result = scriptString(context, getHtml);
      if (result) return result;
      if (context.matchBefore(/[.'"`]$/)) return null;
    }

    const selector = tab === "css" && cssSelector(context);
    if (selector) {
      return {
        from: selector.from,
        options: selectors(getHtml(), selector.text[0]),
        validFor: /^[.#][\p{L}\p{N}_-]*$/u,
      };
    }

    if (!context.explicit || context.matchBefore(/[\p{L}\p{N}_$-]$/u)) return null;
    return { from: context.pos, options: templateOptions(tab, getFields()) };
  }

  const sources = [complete, ...extraSources].map((autocomplete) => ({ autocomplete }));
  return [
    closeBrackets(),
    bracketMatching(),
    // Add to the language's own completions, including embedded CSS and JS in HTML.
    EditorState.languageData.of(() => sources),
    tooltips({ tooltipSpace: (view) => view.dom.getBoundingClientRect() }),
    autocompletion({ activateOnTypingDelay: 80, interactionDelay: 0 }),
  ];
}
