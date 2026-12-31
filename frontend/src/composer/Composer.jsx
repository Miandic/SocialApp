import { t } from "../shared/i18n.js";
import { useDraftField } from "./useDraft.js";
import { useRef, useState } from "react";
import { plugins } from "../api.js";
import EditorBoundary from "../plugins/editor/EditorBoundary.jsx";
import { useLibraryResource } from "../plugins/editor/library.js";
import { escapeText } from "../plugins/document.js";
import { useSession } from "../shared/hooks.js";
import { convertEmoji, insertEmoji, plainText, selectionIn, undoShortcode } from "./editor.js";
import FormatMenu from "./FormatMenu.jsx";
import EmojiPicker from "./EmojiPicker.jsx";
import SubmitButton from "./SubmitButton.jsx";
import { useComposerViewport } from "./viewport.js";

// Each parent owns its draft and sends either { content } or { document }.
// The chat adapter is responsible for serializing and encrypting its payload.
export default function Composer({ interactive, ...props }) {
  useComposerViewport();
  return props.post || interactive ? <DocumentInput {...props} /> : <MessageForm {...props} />;
}

function DocumentInput(props) {
  const { data, loading, error } = useLibraryResource(plugins.defaultSource);
  // Keep the existing rich-text wire format for an unmodified direct message.
  const plain = (plugin) => !plugin || (props.preservePlainText &&
    plugin.html === "{{text}}" && !plugin.css && !plugin.js);

  async function prepare(text, range) {
    // Never use a stale version while another device's change is being fetched.
    const [input, plugin] = await Promise.all([
      import("../plugins/editor/quickInput.js"),
      text && (loading || error) ? plugins.defaultSource() : data,
    ]);
    if (!range && plain(plugin)) return null;
    return input.prepareQuickInput(plugin, text, range);
  }

  return <MessageForm {...props} prepare={prepare} allowFormatting={props.preservePlainText && plain(data)} />;
}

function MessageForm({ send, onTyping, serializeText, post, disabled, slot, draft, setDraft, sending, prepare, allowFormatting }) {
  const { toast } = useSession();
  const setSending = (sending) => slot.update({ sending });
  const editor = useRef(null);
  const caret = useRef(null);
  const conversion = useRef(null);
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

  async function openSource(pickedFiles) {
    if (locked) return;
    const field = editor.current;
    const text = plainText(field);
    setSending(true);
    try {
      const range = textRange(field, text);
      const prepared = await prepare(text, range);
      if (field.isConnected) setDraft({ ...prepared, fromText: true, pickedFiles });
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
      const document = prepare ? await prepare(text) : null;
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

  return (
    <>
      {draft && (
        <EditorBoundary draft={draft} post={post} cancel={returnToText} send={sendDocument} disabled={locked} />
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
            if (prepare && event.clipboardData.files.length) {
              openSource(Array.from(event.clipboardData.files));
              return;
            }
            document.execCommand("insertText", false, event.clipboardData.getData("text/plain"));
          }}
          onDragOver={event => {
            if (event.dataTransfer.types.includes("Files")) event.preventDefault();
          }}
          onDrop={event => {
            if (!event.dataTransfer.files.length) return;
            event.preventDefault();
            if (prepare) openSource(Array.from(event.dataTransfer.files));
          }}
        />
        {!draft && <EmojiPicker onChoose={chooseEmoji} disabled={locked} />}
        {prepare && (
          <button
            className="source-open"
            type="button"
            aria-label={t("Code editor")}
            title={t("Code editor")}
            disabled={locked}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => openSource()}
          >
            &lt;/&gt;
          </button>
        )}
        <SubmitButton type="submit" post={post} disabled={locked} />
        {post && (
          <p id="post-feedback" role="status" className={"post-feedback" + (error ? " error-msg" : "")}>
            {error || (sending && t("Publishing post…"))}
          </p>
        )}
      </form>
      {/* Documents use Modifier plugins. The legacy toolbar is for plain chats only. */}
      {!draft && (!prepare || allowFormatting) && <FormatMenu editor={editor} />}
    </>
  );
}
