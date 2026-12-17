import { useCallback, useEffect, useState } from "react";
import { initializeDevice } from "../devices/device.js";
import { connect } from "./connection.js";

export function useConnection(userId, toast) {
  const [client, setClient] = useState(null);
  const [device, setDevice] = useState(null);
  const [banner, setBanner] = useState(null);
  const [error, setError] = useState(null);
  const [revision, setRevision] = useState(0);
  const [historyRevision, setHistoryRevision] = useState(0);
  const restart = useCallback(() => setRevision((n) => n + 1), []);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setError(null);
    setClient(null);
    setBanner(null);

    initializeDevice(signal)
      .then((current) => {
        if (signal.aborted) return;
        setDevice(current);
        const connection = connect(current, signal, (event) => {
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
  }, [userId, revision, toast]);

  return {
    client,
    device,
    banner,
    error,
    restart,
    historyRevision,
    dismiss: () => setBanner(null),
    refreshHistory: () => setHistoryRevision((n) => n + 1),
  };
}
