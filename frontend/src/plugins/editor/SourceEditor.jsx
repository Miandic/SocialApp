import { useImperativeHandle, useLayoutEffect, useRef } from "react";
import { EditorState } from "@codemirror/state";
import { closeBracketsKeymap } from "@codemirror/autocomplete";
import { EditorView, keymap, lineNumbers, placeholder, drawSelection } from "@codemirror/view";
import { defaultKeymap, history, historyKeymap, indentWithTab, isolateHistory, undoDepth } from "@codemirror/commands";
import { html } from "@codemirror/lang-html";
import { css } from "@codemirror/lang-css";
import { javascript } from "@codemirror/lang-javascript";
import { oneDark } from "@codemirror/theme-one-dark";
import { completionExtensions } from "./completions.js";
import { dismissHints, javascriptHints } from "./javascriptHints.js";
import "./javascriptHints.css";
import { markIssue, syntaxIssue } from "./diagnostics.js";
import { tokenPattern } from "../uniforms.js";

const languages = { html, css, js: javascript };
export const tabs = { html: "HTML", css: "CSS", js: "JavaScript" };

export function SourceTabs({ label, tab, onChange, children, disabled }) {
  return (
    <div className="source-tabs" role="tablist" aria-label={label}>
      {Object.entries(tabs).map(([key, title]) => (
        <button
          type="button"
          role="tab"
          key={key}
          disabled={disabled}
          aria-selected={key === tab}
          onMouseDown={(event) => {
            if (tab !== "uniforms") event.preventDefault();
          }}
          onClick={() => onChange(key)}
        >
          {title}
        </button>
      ))}
      {children}
    </div>
  );
}

// Template tokens can be invalid CSS or JS until substitution.
export function sampleIssue(source) {
  const states = Object.fromEntries(
    Object.keys(tabs).map((name) => [
      name,
      EditorState.create({ doc: source[name], extensions: [languages[name]()] }),
    ]),
  );
  return syntaxIssue(states);
}

function createBuffer(name, { doc, selection }, extensions) {
  return EditorState.create({
    doc,
    selection,
    extensions: [
      languages[name](),
      oneDark,
      lineNumbers(),
      history(),
      drawSelection(),
      EditorView.lineWrapping,
      ...extensions,
      keymap.of([...closeBracketsKeymap, ...historyKeymap, ...defaultKeymap, indentWithTab]),
      EditorView.contentAttributes.of({ "aria-label": tabs[name], spellcheck: "false" }),
      placeholder(tabs[name]),
    ],
  });
}

// Each tab keeps its own selection and edit history. Only one view owns the DOM.
export default function SourceEditor({ ref, draft, tab, recovery, onEditorError, fields, onRestoreChange }) {
  const host = useRef(null);
  const instance = useRef(null);
  const onChange = useRef(null);
  const onSelection = useRef(null);
  const parameters = useRef(fields);

  useLayoutEffect(() => {
    parameters.current = fields;
  }, [fields]);

  useLayoutEffect(() => {
    const { source, range } = draft;
    // Keep only immutable documents and selections across a retry, never a broken view.
    const saved = (recovery.current ??= {
      tab: "html",
      html: { doc: source.html, selection: { anchor: range.from, head: range.to } },
      css: { doc: source.css },
      js: { doc: source.js },
    });
    const buffers = {};
    const checkpoints = [];
    const getFields = () => parameters.current;
    const js = javascriptHints(getFields);
    function remember(name, state) {
      buffers[name] = state;
      saved[name] = { doc: state.doc, selection: state.selection };
    }
    function changed() {
      onSelection.current?.();
      onChange.current?.();
      onRestoreChange?.(checkpoints.length > 0 && Object.values(buffers).every((state) => !state.doc.length));
    }

    // A clear is one operation across three independent CodeMirror histories.
    // Keep the old states intact, and undo subsequent typing before restoring them.
    function undoClear() {
      if (!checkpoints.length || Object.values(buffers).some((state) => state.doc.length)) return false;
      const previous = checkpoints.pop();
      for (const name of Object.keys(tabs)) remember(name, previous[name]);
      view.setState(buffers[instance.current.current]);
      changed();
      view.focus();
      return true;
    }

    function clear() {
      const { current } = instance.current;
      dismissHints(view);
      checkpoints.push({ ...buffers, [current]: view.state });
      for (const name of Object.keys(tabs)) remember(name, makeBuffer(name, { doc: "" }));
      view.setState(buffers[current]);
      changed();
      view.focus();
    }

    function makeBuffer(name, initial) {
      return createBuffer(name, initial, [
        keymap.of([{ key: "Mod-z", run: ({ state }) => checkpoints.length > 0 && !undoDepth(state) && undoClear() }]),
        completionExtensions(
          name,
          () => buffers.html,
          name === "js" ? [js.complete] : [],
          getFields,
        ),
        ...(name === "js" ? js.extensions : []),
        EditorView.exceptionSink.of(onEditorError),
        EditorView.updateListener.of(({ state, docChanged, selectionSet }) => {
          if (docChanged || selectionSet) remember(name, state);
          if (docChanged) changed();
          else if (selectionSet && name === "html") onSelection.current?.();
        }),
      ]);
    }
    for (const name of Object.keys(tabs)) buffers[name] = makeBuffer(name, saved[name]);
    const view = new EditorView({ parent: host.current, state: buffers[saved.tab] });
    instance.current = { buffers, view, current: saved.tab, remember, clear, undoClear, changed };
    if (!draft.library) view.focus();
    return () => {
      view.destroy();
      js.destroy();
    };
  }, [draft, recovery, onEditorError, onRestoreChange]);

  useLayoutEffect(() => {
    const editor = instance.current;
    if (editor.current === tab) return;
    dismissHints(editor.view);
    editor.buffers[editor.current] = editor.view.state;
    editor.current = tab;
    recovery.current.tab = tab;
    editor.view.setState(editor.buffers[tab]);
    editor.view.focus();
  }, [tab, recovery]);

  function editBuffers(edit) {
    const { buffers, current, view, remember } = instance.current;
    buffers[current] = view.state;
    for (const [name, state] of Object.entries(buffers)) {
      const transaction = edit(name, state);
      if (transaction)
        remember(name, state.update({ ...transaction, annotations: isolateHistory.of("full") }).state);
    }
    view.setState(buffers[current]);
    instance.current.changed();
  }

  useImperativeHandle(
    ref,
    () => ({
      focus: () => instance.current.view.focus(),
      clear: () => instance.current.clear(),
      undoClear: () => instance.current.undoClear(),
      insertText(text) {
        const { view } = instance.current;
        view.dispatch(view.state.replaceSelection(text), {
          annotations: isolateHistory.of("full"),
          scrollIntoView: true,
        });
        view.focus();
      },
      watchSelection(listener) {
        onSelection.current = listener;
        return () => {
          onSelection.current = null;
        };
      },
      dismissHints: () => dismissHints(instance.current.view),
      revealCursor() {
        const { view } = instance.current;
        view.requestMeasure();
        view.dispatch({ effects: EditorView.scrollIntoView(view.state.selection.main.head) });
      },
      syntaxIssue: () => syntaxIssue(instance.current.buffers),
      markIssue: (issue) => markIssue(instance.current, issue),
      subscribe(listener) {
        onChange.current = listener;
        return () => {
          onChange.current = null;
        };
      },
      snapshot() {
        const { buffers, current, view } = instance.current;
        buffers[current] = view.state;
        const { from, to } = buffers.html.selection.main;
        const source = Object.fromEntries(
          Object.keys(tabs).map((name) => [name, buffers[name].doc.toString()]),
        );
        return { source, range: { from, to } };
      },
      renameUniform(previous, next) {
        editBuffers((_, state) => {
          const changes = [];
          for (const match of state.doc.toString().matchAll(tokenPattern)) {
            if (match[1] !== previous) continue;
            const from = match.index + 2;
            changes.push({ from, to: from + previous.length, insert: next });
          }
          if (changes.length) return { changes };
        });
      },
      replaceSource({ source, cursor }) {
        editBuffers((name, state) => {
          if (state.doc.toString() === source[name]) return;
          const selection = name === "html" ? { anchor: cursor } : state.selection;
          return {
            changes: { from: 0, to: state.doc.length, insert: source[name] },
            selection: source[name] ? selection : { anchor: 0 },
            scrollIntoView: true,
          };
        });
        instance.current.view.focus();
      },
    }),
    [],
  );

  return <div className="source-editor" ref={host} />;
}
