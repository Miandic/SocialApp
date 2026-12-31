import { useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import { t } from "../../shared/i18n.js";
import DocumentFrame from "./DocumentFrame.jsx";
import DocumentPreview from "./DocumentPreview.jsx";
import useDocumentMenu from "./useDocumentMenu.js";
import { observeDocument } from "./documentLifecycle.js";
import IssueText from "../IssueText.jsx";
import { useMediaGate } from "./MediaConsent.jsx";

export default function PublishedDocument(props) {
  const { html, css, js, media } = props.source;
  const snapshot = [props.documentKey, html, css, js, media?.map(({ ref, id, size }) => [ref, id, size])];
  return <PublishedInstance key={JSON.stringify(snapshot)} {...props} />;
}

function PublishedInstance({ source, title, autoRun = true, actionsRef, documentKey, stateContext, onMenu, stopped }) {
  const root = useRef(null);
  const registration = useRef(null);
  const activity = useRef(null);
  const approvedMedia = useRef(null);
  const mediaGate = useMediaGate(source);
  const [status, setStatus] = useState("hidden");
  const [height, setHeight] = useState(46);
  const [error, setError] = useState(null);
  const [attempt, setAttempt] = useState(0);
  const [override, setOverride] = useState(() => stopped?.has(documentKey) ? false : null);
  const [hasHandlers, setHasHandlers] = useState(false);
  const interactive = !!source.js.trim() || hasHandlers;
  const enabled = !mediaGate && interactive && (override ?? autoRun);

  useLayoutEffect(() => {
    const element = root.current;
    const handle = observeDocument(element, next => {
      if (next === "hidden") approvedMedia.current = null;
      if (next === "hidden" && element.offsetHeight) setHeight(element.offsetHeight);
      setStatus(next);
    });
    registration.current = handle;
    return handle.dispose;
  }, []);

  useLayoutEffect(() => {
    registration.current.setEnabled(enabled);
    // A grant returns a manually started document to automatic playback.
    // An explicit stop always wins, including after scrolling or policy changes.
    if (autoRun && override === true) setOverride(null);
  }, [enabled, autoRun, override]);

  function fail(issue) {
    registration.current.fail();
    setError(issue);
  }

  function run() {
    stopped?.delete(documentKey);
    setOverride(autoRun ? null : true);
    registration.current.run();
    setAttempt(value => value + 1);
    setError(null);
  }

  function stop() {
    stopped?.add(documentKey);
    setOverride(false);
    setError(null);
  }

  const running = enabled && status === "active" && !error;
  useImperativeHandle(actionsRef, () => ({
    stop: running ? stop : undefined,
    restart: running || error ? run : undefined,
    get activity() { return activity.current; },
  }));

  // Keep the activity dialog and revocation available even after a script fails.
  const fallback = error && (
    <RuntimeError error={error} preview={source.preview} onMenu={onMenu} onRestart={run} />
  );
  return (
    <div ref={root} style={{ minHeight: status === "hidden" ? height : 36 }}>
      {status !== "hidden" && mediaGate ? mediaGate : running || error ? (
        <DocumentFrame key={attempt} documentKey={documentKey} stateContext={stateContext} source={source} title={t(title)} approvedMedia={approvedMedia}
          onError={fail} fallback={fallback} onMenu={onMenu} activityRef={activity} />
      ) : status === "hidden" ? source.preview : (
        <DocumentPreview source={source} title={t(title)} onMenu={onMenu} approvedMedia={approvedMedia}
          onRun={interactive ? run : null} waiting={status === "waiting"} onHandlers={() => setHasHandlers(true)} />
      )}
    </div>
  );
}

function RuntimeError({ error, preview, onMenu, onRestart }) {
  const menu = useDocumentMenu(onMenu);
  return (
    <div className="message-runtime-error" {...menu}>
      {preview}
      <div className="plugin-error" role="alert">
        <strong>{t("Runtime error")}</strong>
        <div><IssueText issue={error} language="JavaScript" /></div>
      </div>
      <button type="button" className="btn btn-sm btn-outline" onClick={onRestart}>
        {t("Restart")}
      </button>
    </div>
  );
}
