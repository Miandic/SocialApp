import { useState } from "react";
import { t } from "../../shared/i18n.js";
import DocumentFrame from "./DocumentFrame.jsx";
import useDocumentMenu from "./useDocumentMenu.js";
import "./DocumentPreview.css";

export default function DocumentPreview({ source, title, onMenu, onRun, waiting, onHandlers, approvedMedia }) {
  const [failed, setFailed] = useState(false);
  const menu = useDocumentMenu(onMenu);
  const textOnly = waiting || failed || !source.html.trim();

  return (
    <div className="published-preview" {...menu}>
      {textOnly ? <div className="published-preview-text">{source.preview}</div> : (
        <DocumentFrame previewOnly source={source} title={title} onMenu={onMenu} approvedMedia={approvedMedia}
          onHandlers={onHandlers} onError={() => setFailed(true)} />
      )}
      {onRun && (
        <div className="published-preview-overlay">
          <button type="button" aria-label={t("Run")} title={t("Run")} onClick={onRun}>
            ▶
          </button>
        </div>
      )}
    </div>
  );
}
