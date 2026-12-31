import { useState } from "react";
import { useSession } from "../shared/hooks.js";
import { t } from "../shared/i18n.js";
import "./trust.css";

export default function TrustBanner({ chat }) {
  const { user, trust } = useSession();
  const id = chat.other?.user_id;
  const key = `diffract:trust-dismissed:${user.id}:${id}`;
  const [dismissed, setDismissed] = useState(() => {
    try {
      return localStorage.getItem(key) === "1";
    } catch {
      return false;
    }
  });
  if (!id || chat.is_saved || chat.is_group || dismissed || !trust.settings || trust.isTrusted(id)) return null;

  function dismiss() {
    setDismissed(true);
    try {
      localStorage.setItem(key, "1");
    } catch {
      // The prompt stays hidden for this conversation even when storage is full.
    }
  }

  return (
    <aside className="trust-banner">
      <button type="button" className="view-control" disabled>{t("Block (coming soon)")}</button>
      <button
        type="button"
        id="trust-chat-btn"
        className="btn btn-sm"
        title={t("Allow this author’s JavaScript to run in Trusted authors mode.")}
        disabled={trust.busy}
        onClick={() => trust.setAuthor(id, true)}
      >
        {t("Trust")}
      </button>
      <button type="button" className="view-control trust-dismiss" aria-label={t("Close")} onClick={dismiss}>
        ×
      </button>
    </aside>
  );
}
