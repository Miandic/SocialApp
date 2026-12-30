import { useEffect, useRef, useState } from "react";
import { t } from "../../shared/i18n.js";
import { addressSpace, isSocketOrigin } from "./network/request.js";
import useDocumentMenu from "./useDocumentMenu.js";
import "./NetworkPanels.css";

async function lookup(hostname, type, signal) {
  const query = new URLSearchParams({ name: hostname, type, edns_client_subnet: "0.0.0.0/0" });
  const response = await fetch("https://dns.google/resolve?" + query, {
    signal, credentials: "omit", redirect: "error", referrerPolicy: "no-referrer", cache: "no-store",
  });
  if (!response.ok) return [];
  const { Status, Answer } = await response.json();
  if (Status !== 0 || !Array.isArray(Answer)) return [];
  return Answer.filter(record => record.type === (type === "A" ? 1 : 28))
    .map(record => record.data)
    .filter(ip => typeof ip === "string" && /^[\da-f:.]+$/i.test(ip) && addressSpace(ip) !== "unknown");
}

function AddressLabel({ host }) {
  const space = addressSpace(host);
  const labels = {
    loopback: t("Warning: access to this device"),
    local: t("Warning: access to your local network"),
    public: t("Public IP"),
    unknown: t("Unknown address"),
  };
  return <span data-space={space}>{labels[space]}</span>;
}

function Destination({ url, permission, unisolated }) {
  const { hostname, protocol, port } = url;
  const controller = useRef(null);
  const [busy, setBusy] = useState(false);
  const [ips, setIps] = useState(null);
  useEffect(() => () => controller.current?.abort(), []);

  async function resolve() {
    const request = new AbortController();
    controller.current = request;
    const timeout = setTimeout(() => request.abort(), 6000);
    setBusy(true);
    setIps(null);
    const answers = await Promise.all(["A", "AAAA"].map(type =>
      lookup(hostname, type, request.signal).catch(() => [])));
    clearTimeout(timeout);
    setIps([...new Set(answers.flat())]);
    setBusy(false);
  }

  return (
    <li>
      <div className="network-row">
        <code dir="ltr">{protocol}//{hostname}:{port || (protocol === "https:" || protocol === "wss:" ? 443 : 80)}</code>
        {permission && <strong>{permission}</strong>}
        {!permission && canResolve(url) && (
          <button type="button" className="btn btn-sm btn-outline" disabled={busy} onClick={resolve}>
            {busy ? t("Resolving…") : "Resolve"}
          </button>
        )}
      </div>
      <div aria-live="polite">
        {unisolated && <div className="network-warning">{t("WebSocket without cookie isolation")}</div>}
        {!ips && <AddressLabel host={hostname} />}
        {ips?.length === 0 && t("Could not determine the address")}
        {ips?.map(ip => <div key={ip}><code>{ip}</code> · <AddressLabel host={ip} /></div>)}
      </div>
    </li>
  );
}

function canResolve(url) {
  return addressSpace(url.hostname) === "unknown" && !url.hostname.startsWith("[") && !/^[\d.]+$/.test(url.hostname);
}

export function NetworkPrompt({ origins, onDecision, canRemember, onMenu, unisolated = false }) {
  const [remember, setRemember] = useState(false);
  const menu = useDocumentMenu(onMenu);
  const urls = origins.map(origin => new URL(origin));
  return (
    <section className="network-panel network-prompt" {...menu}>
      <strong>{unisolated ? t("WebSocket without cookie isolation") : t("This message uses the internet. Do you trust this message?")}</strong>
      {unisolated && (
        <p className="network-warning" role="alert">
          {t("Your browser may send cookies and connect using your existing account on the sites below.")}
        </p>
      )}
      <p>{t("Any script in this document can send its contents and your input to these destinations. They can see your IP address.")}</p>
      {urls.some(canResolve) && (
        <p>{t("Resolve sends the domain to Google Public DNS (dns.google), which sees your IP. Your browser may use a different address, including a local one.")}</p>
      )}
      <ul>{urls.map(url => <Destination key={url.origin} url={url} />)}</ul>
      {canRemember && (
        <label>
          <input type="checkbox" checked={remember} onChange={event => setRemember(event.target.checked)} />
          {t("Remember my decision")}
        </label>
      )}
      <div className="network-row">
        <button type="button" className="btn btn-sm" onClick={() => onDecision(false, canRemember && remember)}>{t("Deny access")}</button>
        <button type="button" className="btn btn-sm btn-outline" onClick={() => onDecision(true, canRemember && remember)}>
          {unisolated ? t("Allow without isolation") : t("Allow")}
        </button>
      </div>
    </section>
  );
}

export function NetworkActivity({ stats, allowed, denied, onStop, onRevoke, onClose, isolateSockets = true }) {
  const dialog = useRef(null);
  useEffect(() => {
    const element = dialog.current;
    element.showModal();
    return () => element.close();
  }, []);
  const permissions = new Map([
    ...stats.origins.map(origin => [origin, t("No permission")]),
    ...allowed.map(origin => [origin, t("Allowed")]),
    ...denied.map(origin => [origin, t("Denied")]),
  ]);
  return (
    <dialog ref={dialog} className="network-panel network-activity" aria-label={t("Network activity")} onCancel={onClose}>
      <div className="network-row">
        <strong>{t("Network activity")}</strong>
        <button type="button" className="btn btn-sm btn-outline" onClick={onClose}>{t("Close")}</button>
      </div>
      <dl>
        <dt>{t("Requests")}</dt><dd>{stats.requests}</dd>
        {stats.sockets > 0 && <>
          <dt>{t("WebSocket connections")}</dt><dd>{stats.sockets}</dd>
          <dt>{t("Active WebSockets")}</dt><dd>{stats.activeSockets}</dd>
        </>}
        <dt>{t("Active connections")}</dt><dd>{stats.active}</dd>
        <dt>{t("Bytes sent")}</dt><dd>{stats.sent}</dd>
        <dt>{t("Bytes received")}</dt><dd>{stats.received}</dd>
      </dl>
      {permissions.size ? (
        <ul>{Array.from(permissions, ([origin, permission]) =>
          <Destination key={origin} url={new URL(origin)} permission={permission}
            unisolated={!isolateSockets && isSocketOrigin(origin)} />)}</ul>
      ) : <p>{t("No destinations yet")}</p>}
      <div className="network-row">
        <button type="button" className="btn btn-sm btn-outline" onClick={onStop}>{t("Stop transfers")}</button>
        <button type="button" className="btn btn-sm btn-outline" onClick={onRevoke}>{t("Revoke access")}</button>
      </div>
    </dialog>
  );
}
