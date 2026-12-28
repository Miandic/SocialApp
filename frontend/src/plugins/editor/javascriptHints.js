import { t } from "../../shared/i18n.js";
import { closeCompletion } from "@codemirror/autocomplete";
import { syntaxTree } from "@codemirror/language";
import { StateEffect, StateField } from "@codemirror/state";
import { Decoration, ViewPlugin, keymap, showTooltip } from "@codemirror/view";
import { MAX_BYTES } from "../document.js";
import { isNumeric, starterFields, tokenPattern } from "../uniforms.js";

const setSignature = StateEffect.define();
const signature = StateField.define({
  create: () => null,
  update(value, transaction) {
    if (transaction.docChanged || transaction.selection) return null;
    const change = transaction.effects.find(effect => effect.is(setSignature));
    return change ? change.value : value;
  },
  provide: field => showTooltip.from(field),
});

function tooltip(pos, help) {
  return {
    pos, above: true,
    create() {
      const dom = document.createElement("div");
      dom.className = "cm-signature";
      dom.append(help.prefix);
      help.parameters.forEach((parameter, index) => {
        if (index) dom.append(", ");
        const element = document.createElement(index === help.active ? "strong" : "span");
        element.textContent = parameter;
        dom.append(element);
      });
      dom.append(help.suffix);
      return { dom };
    },
  };
}

export function dismissHints(view) {
  const closed = closeCompletion(view);
  const visible = !!view.state.field(signature, false);
  if (visible || closed) view.dispatch({ effects: setSignature.of(null) });
  return closed || visible;
}

// Preserve offsets and leave tokens inside strings alone. Starter fields can be
// inferred from the current edit before the debounced template preview updates.
function templateScript(state, text, fields) {
  const tree = syntaxTree(state);
  const types = new Map([...starterFields, ...fields].map(field => [field.name, field.type]));
  return text.replace(tokenPattern, (token, name, at) => {
    if (["String", "TemplateString"].includes(tree.resolveInner(at, 1).name)) return token;
    const type = types.get(name);
    const value = isNumeric(type) ? "(0)" : type === "Boolean" ? "true" : '""';
    return value.padEnd(token.length);
  });
}

export function javascriptHints(getFields) {
  let worker;
  let sequence = 0;
  const pending = new Map();
  function destroy() {
    worker?.terminate();
    worker = null;
    for (const resolve of pending.values()) resolve(null);
    pending.clear();
  }

  function request(action, state, pos) {
    if (!worker || state.doc.length > MAX_BYTES) return null;
    let text = state.doc.toString();
    const fields = getFields();
    const template = fields !== undefined;
    if (template && text.includes("{{")) text = templateScript(state, text, fields);
    const id = ++sequence;
    return new Promise(resolve => {
      pending.set(id, resolve);
      worker.postMessage({ id, action, text, pos, template });
    });
  }

  async function complete(context) {
    if (context.matchBefore(/\{\{\w*$/)) return null;
    const word = context.matchBefore(/[\p{L}\p{N}_$]+$/u);
    if (!word && !context.matchBefore(/[.'"`]$/)) return null;
    const options = await request("complete", context.state, context.pos);
    if (!options?.length) return null;
    return { from: word?.from ?? context.pos, options, validFor: /^[\p{L}\p{N}_$]*$/u };
  }

  function start() {
    if (worker !== undefined) return;
    try {
      worker = new Worker(new URL("./javascript.worker.js", import.meta.url), { type: "module" });
      worker.onmessage = ({ data: { id, result } }) => {
        pending.get(id)?.(result);
        pending.delete(id);
      };
      worker.onerror = destroy;
    } catch {
      destroy();
    }
  }

  // A state exists for every tab, but only the visible tab gets a ViewPlugin.
  const observer = ViewPlugin.fromClass(class {
    decorations = Decoration.none;
    constructor(view) {
      this.view = view;
      start();
      this.schedule(true);
    }

    update(update) {
      for (const tr of update.transactions) {
        if (tr.effects.some(effect => effect.is(setSignature) && !effect.value)) this.cancelHelp();
      }
      if (update.docChanged || update.selectionSet) this.schedule(update.docChanged);
    }

    cancelHelp() {
      clearTimeout(this.help);
      this.help = null;
    }

    schedule(changed) {
      const { view } = this;
      const { state } = view;
      const { head } = state.selection.main;
      this.cancelHelp();
      const help = this.help = setTimeout(async () => {
        const result = await request("signature", state, head);
        if (result && this.help === help)
          view.dispatch({ effects: setSignature.of(tooltip(head, result)) });
      }, 120);
      if (!changed) return;
      clearTimeout(this.check);
      this.decorations = Decoration.none;
      this.check = setTimeout(async () => {
        const warnings = await request("warnings", state);
        if (!warnings?.length || !this.view || state.doc !== view.state.doc) return;
        this.decorations = Decoration.set(warnings.map(({ from, to, message }) =>
          Decoration.mark({
            class: "cm-js-warning", attributes: { title: t("Warning: {message}", { message }) },
          }).range(from, to),
        ), true);
        view.dispatch({});
      }, 500);
    }

    destroy() {
      this.cancelHelp();
      clearTimeout(this.check);
      this.view = null;
    }
  }, { decorations: plugin => plugin.decorations });

  return {
    complete, destroy,
    extensions: [observer, signature, keymap.of([{ key: "Escape", run: dismissHints }])],
  };
}
