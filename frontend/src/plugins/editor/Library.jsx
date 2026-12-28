import { t } from "../../shared/i18n.js";
import { useLayoutEffect, useState } from "react";
import PersonalTemplates from "./PersonalTemplates.jsx";
import TemplateSettings from "./TemplateSettings.jsx";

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

export default function Library({ editor, template, select, browse, apply, children, disabled }) {
  return (
    <aside key={template ? "settings" : "list"} className="plugin-library" aria-label={t("Plugins")} inert={disabled}>
      <div className="plugin-heading"><h3>{template?.name || t("Plugins")}</h3></div>
      {template ? (
        <Insertion editor={editor} template={template} apply={apply} back={() => select(null)} />
      ) : (
        <PersonalTemplates choose={() => editor.current.snapshot()} select={select} browse={browse}>
          {children}
        </PersonalTemplates>
      )}
    </aside>
  );
}
