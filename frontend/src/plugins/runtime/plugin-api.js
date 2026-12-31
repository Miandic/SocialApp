import { scopeAttribute, scopeCSS, scopeSelector } from "../scope/css.js";
import { localNames, owner } from "../scope/names.js";
import { createFetch } from "./plugin-fetch.js";
import { createMedia } from "./plugin-media.js";
import { createState } from "./plugin-state.js";
import { createWebSocket } from "./plugin-websocket.js";

const state = createState(document.currentScript.hostPort);
const { media, openLink } = createMedia(document.currentScript.media);
const host = {
  fetch: createFetch(document.currentScript.hostPort),
  websocket: createWebSocket(document.currentScript.hostPort),
  media,
  openLink,
  container: document.currentScript.container,
};

// The runtime is bundled once into the sandbox. Nested runs occur when a user
// saves a composed message as a new template and applies it again.
function run(key, execute, parent, parentPath) {
  const names = localNames(key, parent);
  // DOM prefixes can coincide for "a-b" and "a" > "b". Keep storage segments intact.
  const path = [...parentPath, key];
  const selector = (input) => scopeSelector(String(input), names);
  const querySelector = (input) => document.querySelector(selector(input));

  function applyAttributes(element, attributes) {
    element.setAttribute(owner, names.instance);
    for (const [name, value] of attributes) {
      const key = name === "className" ? "class" : name;
      element.setAttribute(key, scopeAttribute(key.toLowerCase(), String(value), names));
    }
  }

  function createElement(tag, attributes = {}) {
    const element = document.createElement(tag);
    applyAttributes(element, Object.entries(attributes));
    return element;
  }

  function setHTML(target, markup) {
    const element = typeof target === "string" ? querySelector(target) : target;
    if (!element) throw new Error("plugin.setHTML: элемент не найден");
    const template = document.createElement("template");
    template.innerHTML = markup;
    template.content
      .querySelectorAll("meta, base, link, iframe, object, embed, script")
      .forEach((el) => el.remove());
    for (const child of template.content.querySelectorAll("*")) {
      applyAttributes(
        child,
        Array.from(child.attributes, ({ name, value }) => [name, value]),
      );
      if (child.localName === "style") child.textContent = scopeCSS(child.textContent, names);
    }
    element.replaceChildren(template.content);
    return element;
  }

  function addCSS(css) {
    const style = document.createElement("style");
    style.textContent = scopeCSS(String(css), names);
    document.head.append(style);
    return style;
  }

  return execute(
    Object.freeze({
      ...host,
      ...state(path),
      id: (name) => names.qualify(String(name)),
      className: (tokens) => names.attribute("class", String(tokens)),
      getElementById: (name) => document.getElementById(names.qualify(String(name))),
      querySelector,
      querySelectorAll: (input) => document.querySelectorAll(selector(input)),
      createElement,
      setHTML,
      addCSS,
      run: (child, callback) => run(child, callback, names, path),
    }),
  );
}

Object.defineProperty(globalThis, "plugin", {
  value: Object.freeze({ ...host, ...state([]), run: (key, execute) => run(key, execute, null, []) }),
});
