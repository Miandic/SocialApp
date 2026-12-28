import { t } from "../shared/i18n.js";
import { useDraftField } from "./useDraft.js";
import { useRef, useState } from "react";
import { plugins } from "../api.js";
import EditorBoundary from "../plugins/editor/EditorBoundary.jsx";
import { useLibraryResource } from "../plugins/editor/library.js";
import { escapeText } from "../plugins/document.js";
import { useSession } from "../shared/hooks.js";
import { convertEmoji, insertEmoji, plainText, selectionIn, undoShortcode } from "./editor.js";
import QuickInputSetting from "./QuickInputSetting.jsx";
import FormatMenu from "./FormatMenu.jsx";
import EmojiPicker from "./EmojiPicker.jsx";
import { useComposerViewport } from "./viewport.js";

// Each parent owns its draft and sends either { content } or { document }.
// The chat adapter is responsible for serializing and encrypting its payload.
export default function Composer({ interactive, ...props }) {
  useComposerViewport();
  return props.post || interactive ? <DocumentInput {...props} /> : <MessageForm {...props} />;
}

function DocumentInput(props) {
  const { data, loading, error, reload } = useLibraryResource(plugins.defaultSource);

  async function prepare(text, useDefault, range) {
    // Never use a stale version while another device's change is being fetched.
    const [input, plugin] = await Promise.all([
      import("../plugins/editor/quickInput.js"),
      !useDefault ? null : text && (loading || error) ? plugins.defaultSource() : data,
    ]);
    if (!plugin && !range) return null;
    return input.prepareQuickInput(plugin, text, range);
  }

  return <MessageForm {...props} prepare={prepare} reload={reload} />;
}

function MessageForm({ send, onTyping, serializeText, post, disabled, slot, draft, setDraft, sending, applyDefault, prepare, reload }) {
  const { toast } = useSession();
  const setSending = (sending) => slot.update({ sending });
  const editor = useRef(null);
  const caret = useRef(null);
  const conversion = useRef(null);
  const setApplyDefault = (applyDefault) => slot.update({ applyDefault });
  useDraftField(slot, editor, caret);
  const [error, setError] = useState("");
  const locked = disabled || sending;

  function textRange(root, text) {
    const selected = selectionIn(root) ?? caret.current;
    let from = escapeText(text).length;
    let to = from;
    if (selected && root.contains(selected.commonAncestorContainer)) {
      const before = selected.cloneRange();
      before.setStart(root, 0);
      before.setEnd(selected.startContainer, selected.startOffset);
      from = escapeText(plainText(before.cloneContents())).length;
      to = from + escapeText(plainText(selected.cloneContents())).length;
    }
    caret.current = selected;
    return { from, to };
  }

  function returnToText() {
    setDraft(null);
    requestAnimationFrame(() => {
      const field = editor.current;
      if (!field) return;
      field.focus();
      if (caret.current && field.contains(caret.current.commonAncestorContainer)) {
        const selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(caret.current);
      }
    });
  }

  function clearText() {
    slot.clearText();
    caret.current = conversion.current = null;
  }

  async function sendDocument(document) {
    setSending(true);
    try {
      await send({ document });
      if (draft.fromText) clearText();
      setDraft(null);
    } finally {
      setSending(false);
    }
  }

  function input(event) {
    if (!event.nativeEvent.isComposing) conversion.current = convertEmoji(editor.current);
    setError("");
    onTyping?.();
  }

  function keydown(event) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Backspace" && undoShortcode(editor.current, conversion.current))
      event.preventDefault();
    conversion.current = null;
    if (event.key === "Enter") {
      event.preventDefault();
      if (post || event.shiftKey) document.execCommand("insertLineBreak");
      else event.currentTarget.closest("form").requestSubmit();
    }
  }

  async function openSource(library) {
    if (locked) return;
    const field = editor.current;
    const text = plainText(field);
    setSending(true);
    try {
      const range = textRange(field, text);
      const prepared = await prepare(text, applyDefault, range);
      if (field.isConnected) setDraft({ ...prepared, library, fromText: true });
    } catch (error) {
      toast(error.message || t("Couldn’t prepare the draft"));
    } finally {
      setSending(false);
    }
  }

  async function submit(event) {
    event.preventDefault();
    if (locked) return;
    const field = editor.current;
    const text = plainText(field);
    if (!text.trim()) {
      if (post) setError(t("Write something before posting."));
      field.focus();
      return;
    }
    setError("");
    setSending(true);
    try {
      const document = prepare && applyDefault ? await prepare(text, true) : null;
      if (!field.isConnected) return;
      await send(document ? { document } : { content: post ? text : serializeText(field) });
      clearText();
    } catch (error) {
      if (post) setError(error.message || t("Couldn’t publish the post. Try again."));
      else toast(error.message || t("Failed to send message"));
    } finally {
      setSending(false);
      requestAnimationFrame(() => field.focus());
    }
  }

  function chooseEmoji(symbol) {
    insertEmoji(editor.current, symbol, caret.current);
    caret.current = null;
  }

  function changeDefault(hasChanges) {
    if (!draft) return;
    if (!draft.fromText || hasChanges()) toast(t("Your new setting will apply to the next text."));
    else returnToText();
  }

  const defaultOption = (hasChanges) => post && (
    <label className="post-default">
      <input
        type="checkbox"
        checked={applyDefault}
        disabled={locked}
        onChange={(event) => {
          setApplyDefault(event.target.checked);
          changeDefault(hasChanges);
        }}
      />
      {t("Use the default plugin")}
    </label>
  );

  return (
    <>
      {draft && (
        <EditorBoundary draft={draft} post={post} cancel={returnToText} send={sendDocument} disabled={locked}>
          {({ hasChanges, insertEmoji: insertInCode, emojiRef }) => (
            <>
              <QuickInputSetting
                compact
                onSaved={() => {
                  reload();
                  setApplyDefault(true);
                  changeDefault(hasChanges);
                }}
              />
              {defaultOption(hasChanges)}
              <EmojiPicker ref={emojiRef} onChoose={insertInCode} />
            </>
          )}
        </EditorBoundary>
      )}
      <form
        className={post ? "post-composer" : "chat-input"}
        id={post ? "post-form" : "chat-input-form"}
        hidden={!!draft}
        onSubmit={submit}
      >
        <div
          id={post ? "post-content" : "chat-input"}
          className="chat-input-field"
          ref={editor}
          contentEditable={!locked}
          role="textbox"
          aria-label={post ? t("Write a post") : t("Message")}
          aria-invalid={!!error}
          aria-multiline="true"
          data-placeholder={post ? t("What's on your mind?") : prepare ? t("Message") : t("Type a message...")}
          onInput={input}
          onKeyDown={keydown}
          onBlur={() => {
            caret.current = selectionIn(editor.current) ?? caret.current;
            conversion.current = null;
          }}
          onPaste={(event) => {
            event.preventDefault();
            document.execCommand("insertText", false, event.clipboardData.getData("text/plain"));
          }}
        />
        {defaultOption()}
        {prepare && (
          <button
            className="source-open"
            type="button"
            aria-label={t("Code editor")}
            title={t("Code editor")}
            disabled={locked}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => openSource(false)}
          >
            &lt;/&gt;
          </button>
        )}
        {prepare && (
          <button
            className="plugin-toggle"
            type="button"
            aria-label={t("Plugins")}
            title={t("Plugins")}
            disabled={locked}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => openSource(true)}
          >
            P
          </button>
        )}
        {!draft && <EmojiPicker onChoose={chooseEmoji} disabled={locked} />}
        <button className="btn" type="submit" disabled={locked}>
          {post ? t("Post") : t("Send")}
        </button>
        {post && (
          <p id="post-feedback" role="status" className={"post-feedback" + (error ? " error-msg" : "")}>
            {error || (sending && t("Publishing post…"))}
          </p>
        )}
      </form>
      {/* Documents use Modifier plugins. The legacy toolbar is for plain chats only. */}
      {!prepare && <FormatMenu editor={editor} />}
    </>
  );
}
