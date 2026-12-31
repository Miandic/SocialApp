import { t } from "../../shared/i18n.js";
import { memo, useId, useLayoutEffect, useState } from "react";
import { EmojiPanel } from "../../composer/EmojiPicker.jsx";
import PersonalTemplates from "./PersonalTemplates.jsx";
import TemplateSettings from "./TemplateSettings.jsx";
import MediaPlugins from "./MediaPlugins.jsx";

function Insertion({ editor, template, apply, back }) {
  const [snapshot, setSnapshot] = useState(() => editor.current.snapshot());
  useLayoutEffect(() => {
    const input = editor.current;
    return input.watchSelection(() => setSnapshot(input.snapshot()));
  }, [editor]);

  return (
    <TemplateSettings template={template} snapshot={snapshot} apply={apply} back={back}
      currentSnapshot={() => editor.current.snapshot()} />
  );
}

// A draft check shouldn't rerender the entire emoji grid on every edit.
const LibraryTabs = memo(function LibraryTabs({ editor, select, browse, tab, selectTab }) {
  const id = useId();

  function navigate(event) {
    const { firstElementChild: first, lastElementChild: last } = event.currentTarget;
    let target;
    switch (event.key) {
      case "Home": target = first; break;
      case "End": target = last; break;
      case "ArrowLeft":
      case "ArrowRight": target = event.target === first ? last : first; break;
      default: return;
    }
    event.preventDefault();
    target.focus();
    target.click();
  }

  return (
    <>
      <div className="library-tabs" role="tablist" aria-label={t("Emoji and plugins")} onKeyDown={navigate}>
        {["Emoji", "Plugins"].map((name) => (
          <button
            type="button"
            key={name}
            id={id + name}
            role="tab"
            aria-selected={tab === name}
            aria-controls={id}
            tabIndex={tab === name ? 0 : -1}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => selectTab(name)}
          >
            {t(name)}
          </button>
        ))}
      </div>
      <div className="library-content" role="tabpanel" id={id} aria-labelledby={id + tab}>
        {tab === "Emoji" ? (
          <EmojiPanel onChoose={(text) => editor.current.insertText(text)} />
        ) : (
          <PersonalTemplates choose={() => editor.current.snapshot()} select={select} browse={browse} />
        )}
      </div>
    </>
  );
});

export default function Library({ editor, template, select, browse, apply, disabled, tab, selectTab, picked }) {
  return (
    <aside key={template ? "settings" : "list"} className="plugin-library"
      aria-label={template?.name || t("Emoji and plugins")} inert={disabled}>
      {template ? (
        <>
          <div className="plugin-heading"><h3>{template.name}</h3></div>
          <Insertion editor={editor} template={template} apply={apply} back={() => select(null)} />
        </>
      ) : picked ? (
        <MediaPlugins key={picked.id} files={picked.files} select={select} cancel={() => select(null)} />
      ) : (
        <LibraryTabs editor={editor} select={select} browse={browse} tab={tab} selectTab={selectTab} />
      )}
    </aside>
  );
}
