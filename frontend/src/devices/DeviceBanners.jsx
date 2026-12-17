import { useState } from "react";
import { devices } from "../api.js";
import { decryptMessage, storeHistorySnapshot } from "../crypto.js";
import { shareHistory } from "../chat/messages.js";
import { useSession, useTask } from "../shared/hooks.js";

function Approval({ event }) {
  const { user, chat, toast } = useSession();
  const { busy, run, error } = useTask();
  const [approved, setApproved] = useState(false);

  function decide(action) {
    run(async () => {
      if (action === "deny") await devices.revoke(event.device_id);
      else {
        if (!approved) await devices.approve(event.device_id);
        setApproved(true);
        chat.client.invalidate();
        if (action === "history") await shareHistory(user.id, chat.client, event.device_id);
        toast(action === "history" ? "Device approved and history sent." : "Device approved.");
      }
      chat.dismiss();
    });
  }

  return (
    <div id="pending-device-banner" className="device-pending-banner">
      <span>
        New device "<strong>{event.device_name}</strong>" is waiting for approval.
      </span>
      <div className="device-pending-actions">
        <button
          className="btn btn-sm"
          id="approve-device-btn"
          disabled={busy}
          onClick={() => decide("approve")}
        >
          Approve
        </button>
        <button
          className="btn btn-sm"
          id="approve-send-history-btn"
          disabled={busy}
          onClick={() => decide("history")}
        >
          {busy ? "Sending…" : "Approve & send history"}
        </button>
        <button
          className="btn btn-sm btn-outline"
          id="deny-device-btn"
          disabled={busy}
          onClick={() => decide("deny")}
        >
          Deny
        </button>
      </div>
      {error && <span role="alert">{error}</span>}
    </div>
  );
}

function DownloadHistory() {
  const { chat, user } = useSession();
  const { busy, run, error } = useTask();
  const [done, setDone] = useState(false);

  function download() {
    run(async () => {
      const pkg = await devices.getHistoryPackage(chat.device.id);
      if (!pkg) throw new Error("History package not found. It may have expired.");
      const bundles = await devices.getUserBundles(user.id);
      const sender = bundles.find((b) => b.device_id === pkg.sender_device_id);
      const json = await decryptMessage(
        pkg.ciphertext,
        pkg.nonce,
        pkg.sender_device_id,
        sender?.identity_key,
      );
      chat.client.signal.throwIfAborted();
      await storeHistorySnapshot(JSON.parse(json));
      await devices.deleteHistoryPackage(chat.device.id);
      setDone(true);
      chat.refreshHistory();
    });
  }

  return (
    <div className="device-pending-banner">
      {done || error ? (
        <>
          <span>{error || "✅ History restored!"}</span>
          <button className="btn btn-sm btn-outline" onClick={chat.dismiss}>
            Close
          </button>
        </>
      ) : (
        <span>
          📦 Message history is available —{" "}
          <button className="btn btn-sm" id="download-history-btn" disabled={busy} onClick={download}>
            {busy ? "Downloading…" : "Download now"}
          </button>
        </span>
      )}
    </div>
  );
}

export default function DeviceBanners() {
  const {
    chat: { device, banner, dismiss, client },
  } = useSession();
  if (!client || device.plain) return null;
  if (banner?.type === "new_device_pending") return <Approval key={banner.device_id} event={banner} />;
  if (banner?.type === "history_sync_ready") return <DownloadHistory />;
  if (!device.verified)
    return (
      <div id="device-pending-status" className="device-pending-banner device-pending-self">
        <span>
          ⏳ This device is waiting for approval from one of your other devices. Until approved, you can send
          messages but won't have access to message history.
        </span>
      </div>
    );
  if (banner?.type === "device_approved")
    return (
      <div id="history-sync-offer" className="device-pending-banner">
        <span>
          ✅ Device approved! If the other device clicks "Approve & send history" you will receive your
          message history here.
        </span>
        <button className="btn btn-sm" id="dismiss-sync-banner" onClick={dismiss}>
          Got it
        </button>
      </div>
    );
  return null;
}
