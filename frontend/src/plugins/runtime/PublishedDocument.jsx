import { t } from "../../shared/i18n.js";
import { useEffect, useRef, useState } from "react";
import DocumentFrame from "./DocumentFrame.jsx";
import IssueText from "../IssueText.jsx";

export default function PublishedDocument({ source, onMenu, title }) {
  const root = useRef(null);
  const [visible, setVisible] = useState(false);
  const [height, setHeight] = useState(46);
  const [error, setError] = useState(null);
  useEffect(() => {
    const element = root.current;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry.isIntersecting) setHeight(element.offsetHeight);
        setVisible(entry.isIntersecting);
      },
      { root: element.closest(".chat-messages"), rootMargin: "160px" },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  return (
    <div ref={root} style={{ minHeight: visible ? undefined : height }}>
      {error ? (
        <div className="message-runtime-error">
          <div className="plugin-error" role="alert">
            <strong>{t("Runtime error")}</strong>
            <div>
              <IssueText issue={error} language="JavaScript" />
            </div>
          </div>
          <button type="button" className="btn btn-sm btn-outline" onClick={() => setError(null)}>
            {t("Restart")}
          </button>
        </div>
      ) : visible ? (
        <DocumentFrame source={source} title={t(title)} onMenu={onMenu} onError={setError} />
      ) : (
        source.preview
      )}
    </div>
  );
}
