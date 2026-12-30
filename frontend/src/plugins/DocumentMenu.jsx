import { useLayoutEffect, useRef, useState } from "react";
import ContextPopup from "../shared/ContextPopup.jsx";
import { t } from "../shared/i18n.js";
import { SourceTabs } from "./editor/SourceTabs.jsx";

function SourceDialog({ source, close }) {
  const ref = useRef(null);
  const [tab, setTab] = useState(source.html ? "html" : "js");
  useLayoutEffect(() => {
    const dialog = ref.current;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return (
    <dialog className="document-source release-code" ref={ref} aria-label={t("Source code")} onCancel={close}>
      <SourceTabs label={t("Source code")} tab={tab} onChange={setTab}>
        <button type="button" className="view-control" aria-label={t("Close")} onClick={close}>×</button>
      </SourceTabs>
      <pre role="tabpanel">{source[tab]}</pre>
    </dialog>
  );
}

export default function DocumentMenu({ menu, close, onEdit, onCopy, onDelete, id }) {
  const [viewSource, setViewSource] = useState(false);
  const { source, actions } = menu;
  if (viewSource) return <SourceDialog source={source} close={close} />;

  function item(label, action, name) {
    if (!action) return null;
    return (
      <button
        type="button"
        className={"ctx-item view-control" + (name === "delete" ? " ctx-danger" : "")}
        data-action={name}
        onClick={() => {
          close();
          action();
        }}
      >
        {label}
      </button>
    );
  }

  return (
    <ContextPopup id={id} className="msg-ctx-menu" point={menu} close={close}>
      {item(t("Copy text"), onCopy, "copy")}
      {item(t("Stop execution"), actions?.stop)}
      {item(t("Restart"), actions?.restart)}
      {source && (
        <>
          <button type="button" className="ctx-item view-control" onClick={() => setViewSource(true)}>
            {t("Source code")}
          </button>
          {item(t("Edit a copy"), () => onEdit(source))}
        </>
      )}
      {item(t("Network activity"), actions?.activity)}
      {item(t("Delete for everyone"), onDelete, "delete")}
    </ContextPopup>
  );
}
