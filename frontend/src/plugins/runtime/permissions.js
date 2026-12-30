import { parse } from "acorn";
import { normalizeOrigin } from "./network/index.js";

// Inline declarations survive template expansion, copying and encrypted delivery.
// Only comments count. They schedule prompts, never grant access.
export function declaredOrigins(js) {
  const origins = new Set();
  if (js.includes("@connect")) {
    parse(js, {
      ecmaVersion: "latest",
      onComment(block, text) {
        const address = !block && /^\s*@connect\s+(\S+)\s*$/.exec(text)?.[1];
        if (address) origins.add(normalizeOrigin(address));
      },
    });
  }
  return [...origins];
}

// No document text, paths or query strings go into local storage. Edits invalidate
// previous grants, including changes to another plugin sharing the same DOM.
export async function permissionKey(documentKey, { html, css, js, media }) {
  if (!documentKey || !globalThis.crypto?.subtle) return null;
  const snapshot = [documentKey, html, css, js];
  if (media?.length) snapshot.push(media);
  const bytes = new TextEncoder().encode(JSON.stringify(snapshot));
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return "diffract:network:" + Array.from(hash, byte => byte.toString(16).padStart(2, "0")).join("");
}

function readDecisions(key) {
  if (key) {
    try {
      const entries = JSON.parse(localStorage.getItem(key) || "[]");
      return new Map(entries.filter(([origin, allow]) => typeof allow === "boolean" && normalizeOrigin(origin) === origin));
    } catch {
      // Private browsing and corrupt preferences fall back to asking.
    }
  }
  return new Map();
}

export function createPermissions(key, declared, notify) {
  const decisions = readDecisions(key);
  const beforeRun = declared.filter(origin => !decisions.has(origin));
  const pending = new Set();
  let revoked = false;

  function authorize(origin, signal) {
    if (signal.aborted || revoked) return false;
    if (decisions.has(origin)) return decisions.get(origin);
    return new Promise(resolve => {
      function abort() {
        request.finish(false);
        notify();
      }
      const request = {
        origin,
        finish(allowed) {
          signal.removeEventListener("abort", abort);
          pending.delete(request);
          resolve(allowed);
        },
      };
      pending.add(request);
      signal.addEventListener("abort", abort, { once: true });
      notify();
    });
  }

  function decide(origins, allowed, remember) {
    if (revoked) return;
    const saved = readDecisions(key);
    for (const origin of origins) {
      decisions.set(origin, allowed);
      if (remember) saved.set(origin, allowed);
    }
    if (key && remember) {
      try {
        localStorage.setItem(key, JSON.stringify([...saved]));
      } catch {
        // The decision still applies to this run.
      }
    }
    for (const request of pending) {
      if (origins.includes(request.origin)) request.finish(allowed);
    }
    notify();
  }

  return {
    beforeRun,
    authorize,
    decide,
    next: () => pending.values().next().value?.origin,
    list: allowed => [...decisions].filter(([, value]) => value === allowed).map(([origin]) => origin),
    revoke(clearSaved = true) {
      revoked = true;
      for (const request of pending) request.finish(false);
      decisions.clear();
      try {
        if (key && clearSaved) localStorage.removeItem(key);
      } catch {
        // The in-memory grant is always revoked.
      }
      notify();
    },
  };
}
