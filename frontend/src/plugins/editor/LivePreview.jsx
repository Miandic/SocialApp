import { t } from "../../shared/i18n.js";
import { useLayoutEffect, useRef, useState } from "react";
import IssueText from "../IssueText.jsx";
import DocumentFrame from "../runtime/DocumentFrame.jsx";
import { tabs } from "./SourceEditor.jsx";

export default function LivePreview({ checked, issue, onError, close }) {
  // Keep the interactive frame mounted until its replacement has started successfully.
  const [current, setCurrent] = useState(null);
  const pending = !issue && checked !== current ? checked : null;
  const showingPrevious = issue && current && current.id !== issue.id;
  // A previous preview can still send events while the next draft is being checked.
  const active = useRef(null);
  useLayoutEffect(() => {
    active.current = checked;
  }, [checked]);

  return (
    <section className={close ? "document-preview" : "sticker-preview"}>
      <div className="plugin-heading">
        <h3>{t("Preview")}</h3>
        {close && showingPrevious && <small>{t("Showing the last working version.")}</small>}
        {close && (
          <button type="button" className="plugin-icon" aria-label={t("Close preview")} onClick={close}>
            ×
          </button>
        )}
      </div>
      {!close && issue && (
        <div className="plugin-error" role="alert">
          <IssueText issue={issue} language={tabs[issue.tab]} />
          {showingPrevious && <div>{t("Showing the last working version.")}</div>}
        </div>
      )}
      {[current, pending].filter(Boolean).map((frame) => (
        <div
          key={frame.id}
          className={frame === pending ? "preview-pending" : undefined}
          inert={frame === pending}
        >
          <DocumentFrame
            source={frame.source}
            title={frame === pending ? t("Checking code") : t("Preview")}
            onReady={() => {
              if (active.current === frame) setCurrent(frame);
            }}
            onError={(error) => {
              if (active.current === frame) onError({ tab: "js", id: frame.id, ...error });
            }}
          />
        </div>
      ))}
    </section>
  );
}
