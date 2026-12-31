// English source strings double as the fallback. Only UI messages go through t().
import { useLayoutEffect, useSyncExternalStore } from "react";
import chat from "./chat.ru.js";
import editor from "./editor.ru.js";
import social from "./social.ru.js";
import media from "./media.ru.js";

const storageKey = "diffract:language";
const listeners = new Set();
const ru = { ...social, ...chat, ...editor, ...media };

function preference() {
  try {
    const saved = localStorage.getItem(storageKey);
    if (saved === "ru" || saved === "en") return saved;
  } catch {
    // Language selection still works in memory when storage is disabled.
  }
  return "auto";
}

function resolve(value) {
  if (value !== "auto") return value;
  return navigator.language?.split("-")[0] === "ru" ? "ru" : "en";
}

export let language = preference();
export let locale = resolve(language);

function update(value) {
  language = value;
  locale = resolve(value);
  listeners.forEach((notify) => notify());
}

export function setLanguage(value) {
  if (!["ru", "en", "auto"].includes(value)) return;
  try {
    localStorage.setItem(storageKey, value);
  } catch {
    // See preference().
  }
  update(value);
}

function subscribe(notify) {
  listeners.add(notify);
  function sync(event) {
    if (event.type === "storage" && event.key && event.key !== storageKey) return;
    update(event.type === "languagechange" ? language : preference());
  }
  window.addEventListener("languagechange", sync);
  window.addEventListener("storage", sync);
  return () => {
    listeners.delete(notify);
    window.removeEventListener("languagechange", sync);
    window.removeEventListener("storage", sync);
  };
}

// Subscribe at the app root so switching languages preserves drafts and the active route.
export function useLanguage() {
  useSyncExternalStore(subscribe, () => language + ":" + locale);
  useLayoutEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);
}

export function t(source, params) {
  const text = locale === "ru" && Object.hasOwn(ru, source) ? ru[source] : source;
  if (!params) return text;
  return text.replace(/\{(\w+)\}/g, (token, key) => params[key] ?? token);
}
