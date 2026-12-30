import { t } from "../../shared/i18n.js";
import { useEffect, useRef, useState } from "react";
import DocumentFrame from "./DocumentFrame.jsx";
import { observeDocument } from "./documentLifecycle.js";
import IssueText from "../IssueText.jsx";

export default function PublishedDocument(props) {
  const { html, css, js } = props.source;
  return <PublishedInstance key={JSON.stringify([props.documentKey, html, css, js])} {...props} />;
}

function PublishedInstance({ source, title, ...props }) {
  const root = useRef(null);
  const registration = useRef(null);
  const [status, setStatus] = useState("hidden");
  const [height, setHeight] = useState(46);
  const [error, setError] = useState(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const element = root.current;
    const handle = observeDocument(element, next => {
      if (next !== "active" && element.offsetHeight) setHeight(element.offsetHeight);
      setStatus(next);
    });
    registration.current = handle;
    return handle.dispose;
  }, []);

  function fail(issue) {
    registration.current.fail();
    setError(issue);
  }

  function run() {
    registration.current.run();
    setAttempt(value => value + 1);
    setError(null);
  }

  // Keep the activity dialog and revocation available even after a script fails.
  const fallback = error && (
    <div className="message-runtime-error">
      {source.preview}
      <div className="plugin-error" role="alert">
        <strong>{t("Runtime error")}</strong>
        <div><IssueText issue={error} language="JavaScript" /></div>
      </div>
      <button type="button" className="btn btn-sm btn-outline" onClick={run}>
        {t("Restart")}
      </button>
    </div>
  );
  return (
    <div ref={root} style={{ minHeight: status === "active" ? 36 : height }}>
      {status === "active" || error ? (
        <DocumentFrame key={attempt} {...props} source={source} title={t(title)} onError={fail} fallback={fallback} />
      ) : (
        <>
          {source.preview}
          {status === "waiting" && (
            <button type="button" className="btn btn-sm btn-outline" onClick={run}>
              {t("Run")}
            </button>
          )}
        </>
      )}
    </div>
  );
}
