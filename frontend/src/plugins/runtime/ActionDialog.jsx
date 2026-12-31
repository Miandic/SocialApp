import { useLayoutEffect, useRef } from "react";
import { readLink } from "../../shared/links.js";
import { t } from "../../shared/i18n.js";
import { MAX_FILE_SIZE } from "../media/resources.js";
import { destination, downloadName } from "./actions.js";
import { addressSpace } from "./network/request.js";
import { popupAnchor } from "./containerLayout.js";
import "./NetworkPanels.css";

// One prompt across all frames. Never queue actions behind an existing prompt.
let busy = false;

export function requestAction(data, signal, show, reply, viewport) {
  const { action, blob, accept, name } = data;
  const denied = action === "pick" ? null : false;
  if (busy || document.hidden) return reply(denied);
  let url, filename, anchor;
  if (action === "speed") {
    if (!viewport || !Number.isFinite(data.rate) || document.querySelector("dialog[open]")) return reply(false);
    anchor = popupAnchor({ anchor: data.anchor, placement: "top" }, viewport.getBoundingClientRect());
    if (!anchor) return reply(false);
  } else if (action === "open") {
    url = destination(data.url, location.origin);
    if (!url) return reply(false);
  } else if (action === "download") {
    filename = downloadName(name);
    if (!filename || !(blob instanceof Blob) || blob.size > MAX_FILE_SIZE) return reply(false);
  } else if (action !== "pick" || typeof accept !== "string" || accept.length > 512) {
    return reply(denied);
  }
  busy = true;
  let closed = false;
  function release() {
    closed = true;
    busy = false;
    signal.removeEventListener("abort", release);
  }
  signal.addEventListener("abort", release, { once: true });
  show({ action, url, filename, blob, accept, anchor, rate: data.rate, finish(result = denied) {
    if (closed) return;
    release();
    show(null);
    reply(result);
  } });
}

function save(blob, filename) {
  const link = document.createElement("a");
  link.download = filename;
  // Never create a navigable HTML/SVG document with the host's origin.
  link.href = URL.createObjectURL(blob.slice(0, blob.size, "application/octet-stream"));
  try {
    link.click();
  } finally {
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  }
}

export default function ActionDialog({ request }) {
  const { action, url, filename, blob, accept, finish } = request;
  const dialog = useRef(null);
  const input = useRef(null);
  const pick = action === "pick";
  const internal = url && url.origin === location.origin && url.pathname === "/" && !url.search && readLink(url.hash);
  const space = url && !internal && addressSpace(url.hostname);
  useLayoutEffect(() => {
    const element = dialog.current;
    element.showModal();
    return () => element.close();
  }, []);

  function approve(event) {
    if (!event.isTrusted) return;
    if (pick) return input.current.click();
    if (internal) location.hash = url.hash;
    else if (url) window.open(url.href, "_blank", "noopener,noreferrer");
    else save(blob, filename);
    finish(true);
  }

  return (
    <dialog ref={dialog} className="network-panel network-activity" onCancel={() => finish()}
      onClick={event => event.stopPropagation()}>
      <strong>Diffract · {pick ? t("Choose a file?") : url ? t("Open link?") : t("Download file?")}</strong>
      {pick ? (
        <>
          <p>{t("The document will be able to read the selected file.")}</p>
          <input ref={input} hidden type="file" accept={accept} onCancel={() => finish()}
            onChange={event => {
              const file = event.target.files[0];
              finish(file && file.size <= MAX_FILE_SIZE ? file : null);
            }} />
        </>
      ) : url ? (
        <>
          <p dir="ltr"><code>{url.href}</code></p>
          {space === "local" && <p data-space={space}>{t("Warning: access to your local network")}</p>}
          {space === "loopback" && <p data-space={space}>{t("Warning: access to this device")}</p>}
        </>
      ) : <p><bdi>{filename}</bdi> · {blob.size.toLocaleString()} B</p>}
      <div className="network-row">
        <button type="button" className="btn btn-outline" onClick={() => finish()}>{t("Cancel")}</button>
        <button type="button" className="btn" onClick={approve}>
          {pick ? t("Choose file") : url ? t("Open") : t("Download")}
        </button>
      </div>
    </dialog>
  );
}
