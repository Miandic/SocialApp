import { useRef, useState } from "react";
import { createPortal } from "react-dom";
import { auth, devices } from "../api.js";
import { exportIdentityKey, getKeyFingerprint, importIdentityKey, regenerateIdentityKey } from "../crypto.js";
import { useResource, useSession, useTask } from "../shared/hooks.js";

function PasswordGate({ onVerified, cancel, label, prefix = "rk" }) {
  const { busy, run, error } = useTask();
  function submit(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const password = form.elements.password.value;
    run(async () => {
      await auth.verifyPassword(password);
      if (form.isConnected) await onVerified();
    }, "Incorrect password.");
    form.reset();
  }

  return (
    <form className="key-gate" onSubmit={submit}>
      <p>Confirm your account password to continue</p>
      <input
        id={prefix + "-pw-input"}
        type="password"
        autoComplete="current-password"
        name="password"
        placeholder="Your password"
        required
        autoFocus
      />
      <div className="error-msg" role="alert" id={prefix + "-pw-error"}>
        {error}
      </div>
      <div className="button-row">
        <button
          type="button"
          className="btn btn-outline"
          id={prefix + "-pw-cancel"}
          disabled={busy}
          onClick={cancel}
        >
          Cancel
        </button>
        <button className="btn" id={prefix + "-pw-confirm"} disabled={busy}>
          {busy ? "Checking…" : label}
        </button>
      </div>
    </form>
  );
}

function KeyDisplay({ value, id, copyId, children }) {
  const { toast } = useSession();
  const field = useRef(null);
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      toast("Copied!");
    } catch {
      field.current?.select();
      toast("Select and copy your recovery key.");
    }
  }
  return (
    <>
      <textarea id={id} ref={field} rows={5} readOnly value={value} />
      <div className="button-row">
        <button className="btn btn-sm btn-outline" id={copyId} onClick={copy}>
          📋 Copy to clipboard
        </button>
        {children}
      </div>
    </>
  );
}

function RecoveryControls({ modal = false, close, generated }) {
  const { chat, toast } = useSession();
  const [panel, setPanel] = useState("");
  const [code, setCode] = useState("");
  const { busy, run, error, setError } = useTask();

  function toggle(name) {
    setPanel(panel === name ? "" : name);
    setCode("");
    setError("");
  }

  function restore(event) {
    event.preventDefault();
    const key = event.currentTarget.elements.key.value.trim();
    run(async () => {
      if (!key) throw new Error("Paste your recovery key first.");
      await importIdentityKey(key);
      chat.restart();
      toast("Keys restored. Your message history should now be visible.");
      close();
    }, "Invalid recovery key");
  }

  async function regenerate() {
    const current = await devices.list();
    await Promise.all(current.map((device) => devices.revoke(device.id)));
    await regenerateIdentityKey();
    // Export only after the replacement device ID has been persisted.
    generated();
    chat.restart();
  }

  return (
    <div className="key-controls">
      {chat.device?.verified ? (
        <>
          <button
            className="btn btn-outline"
            id={modal ? "rk-export-btn" : "export-key-btn"}
            onClick={() => toggle("export")}
          >
            {modal ? "Show my recovery key" : "Export recovery code"}
          </button>
          {panel === "export" &&
            (code ? (
              <KeyDisplay
                id={modal ? "rk-export-code" : "export-code"}
                copyId={modal ? "rk-copy-btn" : "copy-key-btn"}
                value={code}
              />
            ) : (
              <PasswordGate
                onVerified={async () => setCode(await exportIdentityKey())}
                prefix={modal ? "rk" : "pe"}
                label={modal ? "Show key" : "Show code"}
                cancel={() => toggle("")}
              />
            ))}
          {modal && (
            <>
              <hr />
              <button
                className="btn btn-outline key-danger"
                id="rk-regen-toggle"
                onClick={() => toggle("regenerate")}
              >
                ⚠ Generate new key
              </button>
              {panel === "regenerate" && (
                <div id="rk-regen-area">
                  <p>
                    <strong>This cannot be undone.</strong> Generating a new key removes all your existing
                    devices. You may lose access to your previous messages. Save the new recovery key
                    immediately.
                  </p>
                  <button className="btn btn-danger" id="rk-regen-btn" onClick={() => toggle("confirm")}>
                    Generate new key
                  </button>
                </div>
              )}
              {panel === "confirm" && (
                <PasswordGate label="Confirm & generate" onVerified={regenerate} cancel={() => toggle("")} />
              )}
              <hr />
            </>
          )}
        </>
      ) : (
        <p>
          🔒 Exporting the recovery code is only available on a verified device. Once this device is approved,
          the export option will appear here.
        </p>
      )}
      <button
        className="btn btn-outline"
        id={modal ? "rk-import-toggle" : "show-import-btn"}
        onClick={() => toggle("restore")}
      >
        {modal ? "Restore from recovery key" : "Import recovery code"}
      </button>
      {panel === "restore" && (
        <form onSubmit={restore}>
          <p>
            Paste a previously saved recovery key. Your current keys will be replaced and the device will
            re-register automatically.
          </p>
          <textarea
            name="key"
            id={modal ? "rk-import-code" : "import-code"}
            rows={5}
            placeholder="Paste recovery key here…"
          />
          <div className="error-msg" role="alert">
            {error}
          </div>
          <button className="btn" id={modal ? "rk-import-btn" : "import-key-btn"} disabled={busy}>
            {busy ? "Restoring…" : "Restore & re-register"}
          </button>
        </form>
      )}
    </div>
  );
}

function NewKey({ old, close }) {
  const key = useResource(exportIdentityKey);
  const fingerprint = useResource(getKeyFingerprint);
  return (
    <>
      <h3>🔑 New key generated</h3>
      <p>
        Old fingerprint: <s>{old}</s>
        <br />
        New fingerprint: <code>{fingerprint.data}</code>
      </p>
      <p>Save your new recovery key now.</p>
      {key.error && <div className="error-msg">{key.error.message}</div>}
      {key.data && (
        <KeyDisplay id="rk-new-code" copyId="rk-copy-new" value={key.data}>
          <button className="btn" id="rk-done-new" onClick={close}>
            Done
          </button>
        </KeyDisplay>
      )}
    </>
  );
}

function Warning() {
  return (
    <p>
      Your recovery key lets you restore access to your message history on a new device. Keep it private —
      anyone with this code can read your messages.
    </p>
  );
}

export function RecoveryModal({ close }) {
  const { chat } = useSession();
  const fingerprint = useResource(getKeyFingerprint);
  const [previous, setPrevious] = useState(null);
  return createPortal(
    <div
      id="recovery-key-modal"
      onClick={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <div className="card key-card" role="dialog" aria-modal="true" aria-label="Recovery key">
        {previous ? (
          chat.error ? (
            <button className="btn" onClick={chat.restart}>
              Retry registration
            </button>
          ) : chat.client && chat.client !== previous ? (
            <NewKey old={fingerprint.data} close={close} />
          ) : (
            "Generating…"
          )
        ) : (
          <>
            <div className="button-row" style={{ justifyContent: "space-between" }}>
              <h3>🔑 Recovery key</h3>
              <button className="btn btn-sm btn-outline" id="rk-close" onClick={close}>
                ✕
              </button>
            </div>
            <Warning />
            <p>
              Current key fingerprint: <code id="rk-fingerprint">{fingerprint.data || "—"}</code>
            </p>
            <RecoveryControls modal close={close} generated={() => setPrevious(chat.client)} />
          </>
        )}
      </div>
    </div>,
    document.body,
  );
}

export function SecurityCard() {
  const { navigate } = useSession();
  return (
    <div className="card key-card" id="security-card">
      <h3>Encryption keys</h3>
      <Warning />
      <RecoveryControls close={() => navigate("profile")} />
    </div>
  );
}
