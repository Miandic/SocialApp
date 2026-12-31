import { t } from "../shared/i18n.js";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { categories, searchIndex } from "../shared/emoji.js";
import { Emoji } from "../shared/Emoji.jsx";
import { useOutsideClick } from "../shared/hooks.js";

function Grid({ symbols, choose, first = false }) {
  return (
    <div className="emoji-section-grid">
      {symbols.map((symbol, i) => (
        <button key={i} type="button" className="emoji-cell" data-emoji={symbol} onClick={() => choose(symbol)}>
          <Emoji symbol={symbol} loading={first && i < 64 ? "eager" : "lazy"} />
        </button>
      ))}
    </div>
  );
}

function preserveFocus(event) {
  if (event.target.tagName !== "INPUT") event.preventDefault();
}

export function EmojiPanel({ onChoose }) {
  return (
    <div className="emoji-panel" onMouseDown={preserveFocus}>
      <PickerContent choose={onChoose} />
    </div>
  );
}

function Picker({ anchor, dock, choose, close, onEnter, onLeave }) {
  const popup = useRef(null);
  const name = dock ? "emoji-dock" : "emoji-hover-popup";

  useOutsideClick(popup, (event) => {
    if (anchor.current?.contains(event.target) && event.type === "pointerdown") return;
    if (event.key === "Escape") {
      event.preventDefault();
      anchor.current?.focus({ preventScroll: true });
    }
    close();
  });

  useLayoutEffect(() => {
    const element = popup.current;
    const button = anchor.current;
    const viewport = window.visualViewport;
    function place(event) {
      if (event?.target instanceof Node && element.contains(event.target)) return;
      const rect = button.getBoundingClientRect();
      const x = viewport?.offsetLeft ?? 0;
      const y = viewport?.offsetTop ?? 0;
      const right = x + (viewport?.width ?? innerWidth);
      const bottom = y + (viewport?.height ?? innerHeight);
      const margin = 8;
      const gap = 6;
      const width = Math.min(320, right - x - 2 * margin);
      const above = rect.top - gap - y - margin;
      const below = bottom - margin - rect.bottom - gap;
      const openUp = above >= 350 || above >= below;
      const height = Math.max(0, Math.min(350, openUp ? above : below));
      Object.assign(element.style, {
        width: width + "px",
        height: height + "px",
        left: Math.max(x + margin, Math.min(rect.right, right - margin) - width) + "px",
        top: (openUp ? rect.top - gap - height : rect.bottom + gap) + "px",
      });
    }
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    viewport?.addEventListener("resize", place);
    viewport?.addEventListener("scroll", place);
    const observer = new ResizeObserver(() => place());
    observer.observe(button);
    if (button.parentElement) observer.observe(button.parentElement);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
      viewport?.removeEventListener("resize", place);
      viewport?.removeEventListener("scroll", place);
    };
  }, [anchor]);

  return createPortal(
    <div
      ref={popup}
      id={name}
      className={name}
      role="dialog"
      aria-label={t("Emoji")}
      onMouseEnter={onEnter}
      onMouseLeave={onLeave}
      onMouseDown={preserveFocus}
    >
      <PickerContent choose={choose} hover={!dock} close={dock ? close : undefined} />
    </div>,
    document.body,
  );
}

function PickerContent({ choose, hover = false, close }) {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const body = useRef(null);
  const results = query && searchIndex.filter(({ e, n }) => n.includes(query.toLowerCase()) || e === query);

  function scrollTo(index) {
    setQuery("");
    setActive(index);
    requestAnimationFrame(() => {
      const target = body.current?.children[index];
      if (target) body.current.scrollTop = target.offsetTop - body.current.offsetTop;
    });
  }

  return (
    <>
      <div className="emoji-dock-header">
        <div className="emoji-tabs" id={hover ? "emoji-hp-tabs" : "emoji-dock-tabs"}>
          {categories.map((category, i) => (
            <button
              key={category.name}
              type="button"
              className={"emoji-tab" + (active === i ? " active" : "")}
              data-cat={i}
              title={t(category.name)}
              onClick={() => scrollTo(i)}
            >
              <Emoji symbol={category.icon} />
            </button>
          ))}
        </div>
        {close && (
          <button type="button" className="emoji-dock-close" id="emoji-dock-close" title={t("Close")} onClick={close}>
            ✕
          </button>
        )}
      </div>
      {!hover && (
        <div className="emoji-search-wrap">
          <input
            id="emoji-search"
            className="emoji-search"
            autoComplete="off"
            spellCheck={false}
            aria-label={t("Search emoji…")}
            placeholder={t("Search emoji…")}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
      )}
      <div
        ref={body}
        className={hover ? "emoji-hover-body" : "emoji-dock-body"}
        onScroll={(e) => {
          const el = e.currentTarget;
          if (!query)
            setActive(
              Math.max(
                0,
                Array.from(el.children).findLastIndex(
                  (section) => section.offsetTop - el.offsetTop <= el.scrollTop + 20,
                ),
              ),
            );
        }}
      >
        {results ? (
          results.length ? (
            <Grid symbols={results.map(({ e }) => e)} choose={choose} first />
          ) : (
            <div className="emoji-no-results">{t("No results")}</div>
          )
        ) : (
          categories.map((category, i) => (
            <div key={category.name} className="emoji-section" data-section={i}>
              <div className="emoji-section-label">{t(category.name)}</div>
              <Grid symbols={category.emojis} choose={choose} first={i === 0} />
            </div>
          ))
        )}
      </div>
    </>
  );
}

export default function EmojiPicker({ disabled, onChoose }) {
  const [mode, setMode] = useState(null);
  const timer = useRef(null);
  const button = useRef(null);
  const dock = mode === "dock";
  const stay = () => clearTimeout(timer.current);
  function hideLater() {
    stay();
    timer.current = setTimeout(() => setMode((current) => (current === "hover" ? null : current)), 200);
  }
  useEffect(() => () => clearTimeout(timer.current), []);
  return (
    <>
      <button
        className="emoji-btn"
        type="button"
        id="emoji-btn"
        ref={button}
        aria-label={t("Emoji")}
        title={t("Emoji")}
        aria-haspopup="dialog"
        aria-expanded={!!mode}
        disabled={disabled}
        onPointerEnter={(event) => {
          stay();
          if (event.pointerType === "mouse" && !dock && !disabled) setMode("hover");
        }}
        onMouseLeave={hideLater}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => {
          stay();
          setMode(dock ? null : "dock");
        }}
      >
        <img src="/emoji/apple/64/1f601.png" width={20} height={20} draggable={false} alt="😁" />
      </button>
      {mode && (
        <Picker
          key={mode}
          dock={dock}
          anchor={button}
          close={() => setMode(null)}
          onEnter={stay}
          onLeave={hideLater}
          choose={onChoose}
        />
      )}
    </>
  );
}
