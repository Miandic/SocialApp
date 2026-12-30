import { useEffect, useState } from "react";
import { locale } from "../../shared/i18n.js";
import { createDocument, MAX_BYTES } from "../document.js";

function inspect(input) {
  const { source } = input.snapshot();
  try {
    // Skip parsing oversized pastes. Serialization checks the exact encoded size.
    const length = source.html.length + source.css.length + source.js.length;
    const issue = length <= MAX_BYTES ? input.syntaxIssue() : null;
    if (issue) return { source, issue };
    return { source, document: createDocument(source) };
  } catch (error) {
    return { source, issue: { message: error.message } };
  }
}

export default function useDraftCheck(editor, preview) {
  const [checked, setChecked] = useState(null);
  const [checking, setChecking] = useState(false);
  const [runtime, setRuntime] = useState(null);

  useEffect(() => {
    const input = editor.current;
    let timer;
    let id = 0;
    const check = () => {
      const { source, issue } = inspect(input);
      setChecked({ id: ++id, source, issue });
      setChecking(false);
    };
    check();
    const unsubscribe = input.subscribe(() => {
      // Keep the last diagnostic readable during typing, but never send or run a stale result.
      setChecking(true);
      clearTimeout(timer);
      timer = setTimeout(check, 400);
    });
    return () => {
      clearTimeout(timer);
      unsubscribe();
    };
  }, [editor, locale]);

  const issue = checked?.issue ?? (preview && runtime?.id === checked?.id ? runtime : null);
  const showIssue = issue && (preview || ["html", "css", "js"].some((key) => checked.source[key].trim()));
  useEffect(() => {
    if (!preview) setRuntime(null);
    editor.current?.markIssue(issue);
  }, [editor, preview, issue]);

  function documentToSend() {
    const result = inspect(editor.current);
    if (!result.issue) return result.document;
    setChecked(result);
    return null;
  }

  return { checked: checking ? null : checked, issue: showIssue ? issue : null, setRuntime, documentToSend };
}
