import { lazy } from "react";

let pending;
let ready;

function load() {
  pending ??= import("./DocumentComposer.jsx").then(
    (module) => {
      ready = module.default;
      return module;
    },
    (error) => {
      pending = undefined;
      throw error;
    },
  );
  return pending;
}

export function preloadEditor() {
  // A background failure must not block chat. Opening the editor retries the import.
  load().catch(() => {});
}

// React.lazy remembers a rejection. Each explicit retry needs a fresh wrapper.
export function editorForAttempt() {
  return ready ?? lazy(load);
}
