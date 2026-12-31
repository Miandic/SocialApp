import ts from "typescript";
import declarations from "./plugin.d.ts?raw";

// Only these bundled libraries and the current buffer exist in the worker's file system.
const libraries = import.meta.glob("/node_modules/typescript/lib/lib.{es5,es20*,decorators*,dom*}.d.ts", {
  eager: true,
  query: "?raw",
  import: "default",
});
const script = "/draft.js";
const api = "/plugin.d.ts";
const files = new Map();
for (const [path, text] of Object.entries(libraries)) {
  files.set(path.slice(path.lastIndexOf("/")), ts.ScriptSnapshot.fromString(text));
}

let version = 0;
let source = "";
const service = ts.createLanguageService({
  getCompilationSettings: () => ({
    allowJs: true,
    checkJs: true,
    strictNullChecks: true,
    skipLibCheck: true,
    noLib: true,
    noResolve: true,
    types: [],
    target: ts.ScriptTarget.ESNext,
  }),
  getCurrentDirectory: () => "/",
  getDefaultLibFileName: () => "/lib.es5.d.ts",
  getScriptFileNames: () => [...files.keys()],
  getScriptVersion: (path) => path === script ? String(version) : "0",
  getScriptSnapshot: (path) => files.get(path),
  fileExists: (path) => files.has(path),
  readFile(path) {
    const file = files.get(path);
    return file?.getText(0, file.getLength());
  },
});

const display = ts.displayPartsToString;

function complete(pos) {
  const result = service.getCompletionsAtPosition(script, pos, { includeSymbol: true });
  return result?.entries.map(({ name, kind, symbol }) => {
    const option = { label: name, type: kind };
    const method = symbol?.valueDeclaration;
    if (method?.getSourceFile().fileName === api && ts.isMethodSignature(method)) {
      const checker = service.getProgram().getTypeChecker();
      const example = symbol.getJsDocTags(checker).find(tag => tag.name === "example");
      option.detail = method.type.getText();
      option.info = [
        method.getText(),
        display(symbol.getDocumentationComment(checker)),
        display(example?.text),
      ].join("\n");
      option.boost = 10;
    }
    return option;
  });
}

function signature(pos) {
  const help = service.getSignatureHelpItems(script, pos, {});
  if (!help) return null;
  const item = help.items[help.selectedItemIndex];
  return {
    prefix: display(item.prefixDisplayParts),
    parameters: item.parameters.map(param => display(param.displayParts)),
    active: help.argumentIndex,
    suffix: display(item.suffixDisplayParts),
  };
}

function warnings() {
  return service.getSemanticDiagnostics(script)
    .filter(({ start, length }) => start != null && length > 0)
    .map(({ start, length, messageText }) => ({
      from: start, to: start + length, message: ts.flattenDiagnosticMessageText(messageText, "\n"),
    }));
}

const actions = { complete, signature, warnings };
self.onmessage = ({ data: { id, action, text, pos, template } }) => {
  try {
    if (!files.has(api)) {
      const type = template ? "PluginInstance" : "PluginHost";
      files.set(api, ts.ScriptSnapshot.fromString(declarations + "\ndeclare const plugin: " + type + ";"));
    }
    if (!version || text !== source) {
      source = text;
      files.set(script, ts.ScriptSnapshot.fromString(text));
      version++;
    }
    self.postMessage({ id, result: actions[action](pos) });
  } catch {
    // An incomplete draft must never disable CodeMirror's built-in suggestions.
    self.postMessage({ id, result: null });
  }
};
