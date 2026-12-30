import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { trust } from "../api.js";
import { t } from "./i18n.js";

export function useTrust(userId, client, toast) {
  const [settings, setSettings] = useState(null);
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const authors = useMemo(() => new Set(settings?.authors), [settings]);
  const revision = useRef(0);
  const writing = useRef(false);
  const connected = useRef(false);

  // An older HTTP response must never restore a grant after a revocation.
  const refresh = useCallback(async () => {
    if (!connected.current) return;
    const request = ++revision.current;
    // The server can broadcast our own change before the write response.
    // Defer reads until it completes so the result includes the change.
    if (writing.current) return;
    setFailed(false);
    try {
      const data = await trust.get();
      if (request === revision.current) setSettings(data);
    } catch {
      if (request === revision.current) {
        setSettings(null);
        setFailed(true);
      }
    }
  }, []);

  useEffect(() => {
    connected.current = true;
    refresh();
    const unsubscribe = client?.subscribe(({ type }) => {
      if (type === "connected" || type === "reconnected") connected.current = true;
      if (type === "trust_changed" || type === "connected" || type === "reconnected") refresh();
      if (type === "disconnected") {
        connected.current = false;
        revision.current++;
        setSettings(null);
        setFailed(true);
      }
    });
    function onVisibilityChange() {
      if (!document.hidden) refresh();
    }
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      connected.current = false;
      revision.current++;
      unsubscribe?.();
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [client, refresh]);

  async function save(change, restricted) {
    if (writing.current || !connected.current || !settings) return;
    const request = ++revision.current;
    writing.current = true;
    setSaving(true);
    // Apply reductions immediately. Only a confirmed snapshot may grant access.
    if (restricted) setSettings(restricted);
    let data;
    try {
      data = await change();
    } catch {
      setSettings(null);
      toast(t("Couldn’t save trust settings."));
    } finally {
      writing.current = false;
      setSaving(false);
      if (data && request === revision.current) setSettings(data);
      else refresh();
    }
  }

  function canRun(kind, authorId) {
    if (typeof authorId !== "string" || !authorId || (kind !== "messages" && kind !== "posts")) return false;
    if (authorId === userId) return true;
    const mode = settings?.[kind];
    return mode === "all" || (mode === "trusted" && authors.has(authorId));
  }

  return {
    settings, failed, refresh, canRun,
    busy: saving || !settings,
    isTrusted: (id) => authors.has(id),
    setMode(kind, mode) {
      const restrict = mode === "none" || (mode === "trusted" && settings?.[kind] === "all");
      return save(() => trust.update({ [kind]: mode }), restrict && { ...settings, [kind]: mode });
    },
    setAuthor(id, trusted) {
      const revoke = !trusted && settings && { ...settings, authors: settings.authors.filter(author => author !== id) };
      return save(() => trust.setAuthor(id, trusted), revoke);
    },
  };
}
