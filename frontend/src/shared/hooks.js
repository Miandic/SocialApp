import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";

export const Session = createContext(null);
export const useSession = () => useContext(Session);

// The request belongs to this view. A later refresh or unmount supersedes it.
export function useResource(load, key) {
  const [revision, setRevision] = useState(0);
  const [state, setState] = useState({ loading: true });
  const reload = useCallback(() => setRevision((n) => n + 1), []);

  useEffect(() => {
    let current = true;
    setState((prev) => ({ data: prev.data, loading: true }));
    load(key).then(
      (data) => {
        if (current) setState({ data, loading: false });
      },
      (error) => {
        if (current) setState((prev) => ({ data: prev.data, error, loading: false }));
      },
    );
    return () => {
      current = false;
    };
  }, [load, key, revision]);

  return { ...state, reload };
}

export function useTask() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const active = useRef(false);

  async function run(task, fallback) {
    if (active.current) return;
    active.current = true;
    setBusy(true);
    setError("");
    try {
      await task();
    } catch (err) {
      setError(err.message || fallback || "Something went wrong");
    } finally {
      active.current = false;
      setBusy(false);
    }
  }

  return { busy, error, run, setError };
}

export function useOutsideClick(ref, close) {
  useEffect(() => {
    function onClick(event) {
      if (ref.current && !ref.current.contains(event.target)) close(event);
    }
    function onKey(event) {
      if (event.key === "Escape") close(event);
    }
    document.addEventListener("pointerdown", onClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onClick);
      document.removeEventListener("keydown", onKey);
    };
  }, [ref, close]);
}
