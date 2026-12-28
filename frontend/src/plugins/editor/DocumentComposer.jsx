import { t } from "../../shared/i18n.js";
import { useLayoutEffect, useRef, useState } from "react";
import SourceEditor, { SourceTabs, tabs } from "./SourceEditor.jsx";
import Library from "./Library.jsx";
import LivePreview from "./LivePreview.jsx";
import IssueText from "../IssueText.jsx";
import useDraftCheck from "./useDraftCheck.js";
import { useSession } from "../../shared/hooks.js";
import { plugins } from "../../api.js";
import { useEditorBack, usePhoneLayout } from "../../composer/viewport.js";

// Keep the panel position across composers for the lifetime of the signed-in session.
const libraryPositions = new WeakMap();

export default function DocumentComposer({
  draft, post, cancel, send, disabled, recovery, onEditorError, children,
}) {
  const { toast, drafts } = useSession();
  const editor = useRef(null);
  const emojiRef = useRef(null);
  const [tab, setTab] = useState(() => recovery.current?.tab ?? "html");
  const [library, setLibrary] = useState(() => draft.library && !recovery.current);
  const [template, setTemplate] = useState(null);
  const [browse] = useState(() => libraryPositions.get(drafts) ?? { section: "mine", offsets: {} });
  useLayoutEffect(() => {
    libraryPositions.set(drafts, browse);
  }, [drafts, browse]);
  const phone = usePhoneLayout();
  const [expanded, setExpanded] = useState(false);
  const [preview, setPreview] = useState(false);
  const [sending, setSending] = useState(false);
  const [confirmation, confirm] = useState(null);
  const discard = !!confirmation;
  const [canRestore, setCanRestore] = useState(false);
  const { checked, issue, setRuntime, documentToSend } = useDraftCheck(editor, preview);
  const canSend = !disabled && !sending && !discard && !!checked && !checked.issue;

  function hasChanges() {
    const { source } = editor.current.snapshot();
    return Object.keys(tabs).some((key) => draft.source[key] !== source[key]);
  }

  useLayoutEffect(() => {
    if (discard || sending) return;
    const input = editor.current;
    input.focus();
    let frame;
    function reveal() {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => input.revealCursor());
    }
    reveal();
    window.visualViewport?.addEventListener("resize", reveal);
    return () => {
      cancelAnimationFrame(frame);
      window.visualViewport?.removeEventListener("resize", reveal);
    };
  }, [expanded, preview, library, discard, sending]);

  useEditorBack(close);

  function showCode() {
    setTemplate(null);
    setLibrary(false);
    setPreview(false);
  }

  function togglePreview() {
    if (preview) return showCode();
    editor.current.dismissHints();
    setTemplate(null);
    setLibrary(false);
    setPreview(true);
  }

  function selectTab(name) {
    // Reselecting a tab after using the preview doesn't trigger a buffer change.
    if (name === tab) editor.current.focus();
    else setTab(name);
  }

  function clearSource() {
    confirm(null);
    showCode();
    editor.current.clear();
  }

  function insertEmoji(text) {
    showCode();
    editor.current.insertText(text);
  }

  function apply(insertion) {
    showCode();
    editor.current.replaceSource(insertion);
    setTab("html");
    if (template.version_id) {
      plugins.used(template.id, template.version_id).catch(() => toast(t("Could not update recent plugins")));
    }
  }

  function returnToText() {
    if (hasChanges()) {
      confirm("leave");
      return true;
    }
    cancel();
    return false;
  }

  function close() {
    if (emojiRef.current?.dismiss()) return true;
    if (sending) return true;
    if (discard) {
      confirm(null);
      return true;
    }
    if (editor.current.dismissHints()) return true;
    if (template) {
      setTemplate(null);
      return true;
    }
    if (library || preview) {
      showCode();
      return true;
    }
    if (expanded) {
      setExpanded(false);
      return true;
    }
    return returnToText();
  }

  async function submit() {
    if (!canSend) return;
    try {
      const document = documentToSend();
      if (!document) return;
      setSending(true);
      await send(document);
    } catch (error) {
      toast(t(error.message));
      setSending(false);
    }
  }

  return (
    <div className="document-workspace" data-expanded={expanded}>
      <section
        className="document-composer"
        data-preview={preview}
        aria-label={post ? t("Post editor") : t("Message editor")}
      >
        {preview && (
          <LivePreview checked={checked} issue={issue} onError={setRuntime} close={togglePreview} />
        )}
        <div className="document-actions">
          <button
            type="button"
            className="plugin-icon"
            aria-label={t("Return to text")}
            title={t("Return to text")}
            onMouseDown={(event) => event.preventDefault()}
            onClick={returnToText}
            disabled={sending || discard}
          >
            ←
          </button>
          <button
            type="button"
            className="plugin-icon document-expand"
            aria-label={expanded ? t("Collapse editor") : t("Expand editor")}
            title={expanded ? t("Collapse editor") : t("Expand editor")}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => setExpanded(!expanded)}
            disabled={sending || discard}
          >
            {expanded ? "↙" : "↗"}
          </button>
          <button
            type="button"
            className="plugin-icon"
            aria-label={t("Clear all")}
            title={t("Clear all")}
            onClick={() => {
              if (Object.values(editor.current.snapshot().source).some(Boolean)) confirm("clear");
            }}
            disabled={sending || discard}
          >
            <svg
              aria-hidden="true"
              width="18"
              height="18"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7" />
            </svg>
          </button>
          <button
            type="button"
            className="preview-tab"
            aria-expanded={preview}
            onMouseDown={(event) => event.preventDefault()}
            onClick={togglePreview}
            disabled={sending || discard}
          >
            {t("Preview")}
          </button>
          <button type="button" className="btn btn-sm document-submit" disabled={!canSend} onClick={submit}
            aria-label={post ? t("Post") : t("Send")}>
            <span>{post ? t("Post") : t("Send")}</span>
            <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="currentColor">
              <path d="M3 3 22 12 3 21l2-8 10-1-10-1z" />
            </svg>
          </button>
        </div>
        {discard && (
          <div className="discard-source" role="alertdialog" aria-labelledby="confirm-title">
            <span id="confirm-title">
              {confirmation === "clear" ? t("Clear all tabs?") : t("Discard changes?")}
            </span>
            <button autoFocus type="button" className="btn btn-sm btn-outline" onClick={() => confirm(null)}>
              {t("Keep")}
            </button>
            <button type="button" className="btn btn-sm" onClick={confirmation === "clear" ? clearSource : cancel}>
              {confirmation === "clear" ? t("Clear") : t("Delete")}
            </button>
          </div>
        )}
        <SourceTabs
          label={post ? t("Post code") : t("Message code")}
          tab={tab}
          disabled={sending || discard}
          onChange={selectTab}
        >
          <button
            type="button"
            className="plugin-toggle"
            aria-label={t("Plugins")}
            title={t("Plugins")}
            aria-expanded={library}
            disabled={sending || discard}
            onClick={() => {
              editor.current.dismissHints();
              setTemplate(null);
              setPreview(false);
              setLibrary(!library);
            }}
          >
            P
          </button>
        </SourceTabs>
        {canRestore && (
          <button
            type="button"
            className="library-link"
            disabled={discard || sending}
            onClick={() => editor.current.undoClear()}
          >
            {t("Undo clear")}
          </button>
        )}
        <div className="document-code" inert={sending || discard}>
          <SourceEditor
            ref={editor}
            draft={draft}
            tab={tab}
            recovery={recovery}
            onEditorError={onEditorError}
            onRestoreChange={setCanRestore}
          />
        </div>
        <div className="source-feedback">
          {issue && (
            <div className="plugin-error source-error" role="alert">
              <IssueText issue={issue} language={tabs[issue.tab]} compact={phone} />
            </div>
          )}
        </div>
      </section>
      {library && (
        <Library
          disabled={sending || discard}
          editor={editor}
          browse={browse}
          template={template}
          select={setTemplate}
          apply={apply}
        >
          {phone && children && (
            <div className="quick-tools">{children({ insertEmoji, hasChanges, emojiRef })}</div>
          )}
        </Library>
      )}
    </div>
  );
}
