import { t } from "../shared/i18n.js";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { COLOR_PALETTE, GOOGLE_FONTS, loadGoogleFont, sizes } from "../chat/content/styles.js";
import { applyFormat, selectionIn } from "./editor.js";

const actions = [
  ["bold", "Bold", <b>B</b>],
  ["underline", "Underline", <u>U</u>],
  ["strike", "Strikethrough", <s>S</s>],
  ["mono", "Monospace", "{ }"],
  ["color", "Color", "●"],
  ["font", "Font & Size", "Aa"],
  ["clear", "Clear styles", "✕"],
];

function FontList({ apply }) {
  const [query, setQuery] = useState("");
  const list = useRef(null);
  useEffect(() => {
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            loadGoogleFont(entry.target.dataset.font);
            observer.unobserve(entry.target);
          }
        }
      },
      { root: list.current, rootMargin: "80px" },
    );
    for (const child of list.current.children) observer.observe(child);
    return () => observer.disconnect();
  }, [query]);

  return (
    <>
      <div className="subpanel-title">{t("Size")}</div>
      <div className="size-row">
        {Object.keys(sizes).map((key) => (
          <button key={key} className="fmt-btn size-btn" data-size={key} onClick={() => apply("size:" + key)}>
            {key === "sm" ? "S" : key === "lg" ? "L" : key.toUpperCase()}
          </button>
        ))}
      </div>
      <div className="subpanel-title" style={{ marginTop: 10 }}>
        {t("Font")}
      </div>
      <input
        id="font-search"
        className="font-search"
        placeholder={t("Search fonts...")}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      <div className="font-list" id="font-list-scroller" ref={list}>
        {GOOGLE_FONTS.filter((font) => font.toLowerCase().includes(query.toLowerCase())).map((font) => (
          <div
            key={font}
            className="font-item"
            data-font={font}
            style={{ fontFamily: "'" + font + "',sans-serif" }}
            onClick={() => apply("font:" + font)}
          >
            {font}
          </div>
        ))}
      </div>
    </>
  );
}

function Colors({ apply }) {
  const custom = useRef(null);
  return (
    <>
      <div className="subpanel-title">{t("Color")}</div>
      <div className="color-grid">
        {COLOR_PALETTE.map((color) =>
          color === "custom" ? (
            <button
              key={color}
              className="color-swatch color-custom"
              data-color={color}
              title={t("Custom")}
              onClick={() => custom.current.click()}
            >
              🎨
            </button>
          ) : (
            <button
              key={color}
              className="color-swatch"
              data-color={color}
              style={{ background: color }}
              title={color}
              onClick={() => apply("color:" + color)}
            />
          ),
        )}
      </div>
      <input
        type="color"
        hidden
        id="custom-color-input"
        aria-label={t("Custom chat text color")}
        ref={custom}
        onChange={(e) => apply("color:" + e.target.value)}
      />
    </>
  );
}

export default function FormatMenu({ editor }) {
  const [selection, setSelection] = useState(null);
  const [panel, setPanel] = useState(null);
  const container = useRef(null);

  useEffect(() => {
    function update() {
      if (container.current?.contains(document.activeElement)) return;
      const range = selectionIn(editor.current);
      setSelection(range && !range.collapsed ? range : null);
      setPanel(null);
    }
    function dismiss(event) {
      if (!container.current?.contains(event.target)) setSelection(null);
    }
    document.addEventListener("selectionchange", update);
    document.addEventListener("pointerdown", dismiss);
    return () => {
      document.removeEventListener("selectionchange", update);
      document.removeEventListener("pointerdown", dismiss);
    };
  }, [editor]);

  function action(key) {
    if (key === "font" || key === "color") {
      setPanel(panel === key ? null : key);
      return;
    }
    applyFormat(editor.current, selection, key);
    setSelection(null);
    setPanel(null);
  }

  if (!selection) return null;
  const rect = selection.getBoundingClientRect();
  const top = Math.max((window.visualViewport?.offsetTop ?? 0) + 8, rect.top - 52);
  const left = Math.max(8, Math.min(rect.left + rect.width / 2 - 170, innerWidth - 360));
  return createPortal(
    <div
      ref={container}
      onMouseDown={(e) => {
        if (e.target.tagName !== "INPUT") e.preventDefault();
      }}
    >
      <div id="fmt-menu" className="fmt-menu" style={{ display: "flex", top, left }}>
        {actions.map(([key, title, symbol]) => (
          <button key={key} className="fmt-btn" data-fmt={key} title={t(title)} onClick={() => action(key)}>
            {symbol}
          </button>
        ))}
      </div>
      {panel && (
        <div
          id="fmt-subpanel"
          className="fmt-subpanel"
          style={{
            left: Math.min(left, innerWidth - 240),
            ...(top < 170 ? { top: top + 52 } : { bottom: innerHeight - top + 6 }),
            maxHeight: top < 170 ? innerHeight - top - 60 : top - 12,
            overflowY: "auto",
          }}
        >
          {panel === "color" ? <Colors apply={action} /> : <FontList apply={action} />}
        </div>
      )}
    </div>,
    document.body,
  );
}
