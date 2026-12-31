import { useCallback, useEffect, useMemo, useState } from "react";
import { initializeDevice } from "../devices/device.js";
import { createAccountCrypto } from "../crypto.js";
import { connect } from "./connection.js";
import { auth } from "../api.js";

export function useConnection(userId, toast) {
  const keys = useMemo(() => createAccountCrypto(userId), [userId]);
  const [client, setClient] = useState(null);
  const [device, setDevice] = useState(null);
  const [banner, setBanner] = useState(null);
  const [error, setError] = useState(null);
  const [revision, setRevision] = useState(0);
  const [historyRevision, setHistoryRevision] = useState(0);
  const restart = useCallback(() => setRevision((n) => n + 1), []);

  useEffect(() => {
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, auth.sessionSignal()]);
    setError(null);
    setClient(null);
    setBanner(null);

    initializeDevice(userId, keys, signal)
      .then((current) => {
        if (signal.aborted) return;
        setDevice(current);
        const connection = connect(current, keys, signal, (event) => {
          switch (event.type) {
            case "error":
              toast(event.message || "Server error");
              break;
            case "device_approved":
              if (event.device_id === current.id) {
                setDevice({ ...current, verified: true });
                setBanner(event);
              }
              break;
            case "history_sync_ready":
              if (!current.plain && event.sender_device_id !== current.id) setBanner(event);
              break;
            case "new_device_pending":
              if (!current.plain && event.device_id !== current.id) setBanner(event);
              break;
            case "reconnected":
              setHistoryRevision((n) => n + 1);
              break;
          }
        });
        setClient(connection);
      })
      .catch((err) => {
        if (!signal.aborted) setError(err);
      });

    return () => controller.abort();
  }, [userId, keys, revision, toast]);

  return {
    client,
    keys,
    device,
    banner,
    error,
    restart,
    historyRevision,
    dismiss: () => setBanner(null),
    refreshHistory: () => setHistoryRevision((n) => n + 1),
  };
}
