import { t } from "../../shared/i18n.js";
import { ensureSyntaxTree, language } from "@codemirror/language";
import { diagnosticCount, setDiagnostics } from "@codemirror/lint";
import { parse } from "acorn";

// The sandbox loads a classic script. Check its grammar and scope without executing it.
function scriptIssue(doc) {
  try {
    parse(doc.toString(), { ecmaVersion: "latest", sourceType: "script" });
    return null;
  } catch (error) {
    if (!(error instanceof SyntaxError) || !error.loc) throw error;
    return {
      tab: "js",
      line: error.loc.line,
      column: error.loc.column + 1,
      message: t(error.message.replace(/ \(\d+:\d+\)$/, "")),
    };
  }
}

// Lezer recovers an open element at EOF. Some HTML elements legally omit the end tag.
const optionalEnd = new Set(
  "html head body li dt dd p rt rp optgroup option colgroup thead tbody tfoot tr td th".split(" "),
);

function problem(node, doc) {
  if (node.name === "MismatchedCloseTag") return t("The closing tag does not match the opening tag.");
  if (node.name === "IncompleteTag" || node.name === "IncompleteCloseTag") return t("Incomplete tag.");
  if (node.name === "OpenTag") {
    const tag = node.node;
    const name = tag.getChild("TagName");
    const last = tag.parent?.lastChild;
    if (
      name &&
      tag.lastChild?.name === "EndTag" &&
      last &&
      !["CloseTag", "MismatchedCloseTag", "IncompleteCloseTag"].includes(last.name)
    ) {
      const text = doc.sliceString(name.from, name.to);
      if (!optionalEnd.has(text.toLowerCase())) return t("Missing closing tag </{tag}>.", { tag: text });
    }
  }
  if (node.name === "Declaration" && node.node.lastChild?.name === ":") return t("Missing property value.");
  if (!node.type.isError) return null;
  if (node.from === doc.length) return t("Unexpected end of code. Check brackets and quotes.");
  const token = doc.sliceString(node.from, Math.min(node.from + 24, Math.max(node.to, node.from + 1)));
  return token.trim() ? t("Syntax error near “{token}”.", { token }) : t("Syntax error.");
}

// Inactive tabs can have a partially parsed tree. Check the entire document before running it.
export function syntaxIssue(buffers) {
  for (const [tab, state] of Object.entries(buffers)) {
    const { doc } = state;
    if (!doc.length) continue;
    if (tab === "js") {
      const issue = scriptIssue(doc);
      if (issue) return issue;
      continue;
    }
    const tree = ensureSyntaxTree(state, doc.length) ?? state.facet(language).parser.parse(doc.toString());
    const cursor = tree.cursor();
    do {
      const message = problem(cursor, doc);
      if (message) {
        const line = doc.lineAt(cursor.from);
        return { tab, line: line.number, column: cursor.from - line.from + 1, message };
      }
    } while (cursor.next());
  }
  return null;
}

export function markIssue({ buffers, current, view }, issue) {
  for (const tab of Object.keys(buffers)) {
    const state = tab === current ? view.state : buffers[tab];
    const diagnostics = [];
    if (issue?.tab === tab && issue.line > 0 && issue.line <= state.doc.lines) {
      const line = state.doc.line(issue.line);
      const from = Math.min(line.from + (issue.column || 1) - 1, Math.max(line.from, line.to - 1));
      const to = issue.column ? Math.min(line.to, from + (issue.length ?? 1)) : line.to;
      diagnostics.push({ from, to, severity: "error", message: issue.message });
    }
    if (!diagnostics.length && !diagnosticCount(state)) continue;
    const transaction = state.update(setDiagnostics(state, diagnostics));
    if (tab === current) view.dispatch(transaction);
    buffers[tab] = transaction.state;
  }
}
