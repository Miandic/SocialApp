import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { categories, searchIndex } from "../../shared/emoji.js";
import { Emoji } from "../../shared/Emoji.jsx";
import { insertEmoji } from "./editor.js";

function Grid({ symbols, choose }) {
  return (
    <div className="emoji-section-grid">
      {symbols.map((symbol, i) => (
        <button key={i} className="emoji-cell" data-emoji={symbol} onClick={() => choose(symbol)}>
          <Emoji symbol={symbol} loading="lazy" />
        </button>
      ))}
    </div>
  );
}

function Picker({ dock, choose, close, position, onEnter, onLeave }) {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const body = useRef(null);
  const results = query && searchIndex.filter(({ e, n }) => n.includes(query.toLowerCase()) || e === query);
  const name = dock ? "emoji-dock" : "emoji-hover-popup";

  function scrollTo(index) {
    setQuery("");
    setActive(index);
    requestAnimationFrame(() => {
      const target = body.current?.children[index];
      if (target) body.current.scrollTop = target.offsetTop - body.current.offsetTop;
    });
  }

  return createPortal(
    <div
      id={name}
      className={name}
      style={position}
      onMouseEnter={onEnter}
      onMouseLeave={onLeave}
      onMouseDown={(event) => {
        if (event.target.tagName !== "INPUT") event.preventDefault();
      }}
    >
      <div className="emoji-dock-header">
        <div className="emoji-tabs" id={dock ? "emoji-dock-tabs" : "emoji-hp-tabs"}>
          {categories.map((category, i) => (
            <button
              key={category.name}
              className={"emoji-tab" + (active === i ? " active" : "")}
              data-cat={i}
              title={category.name}
              onClick={() => scrollTo(i)}
            >
              <Emoji symbol={category.icon} />
            </button>
          ))}
        </div>
        {dock && (
          <button className="emoji-dock-close" id="emoji-dock-close" title="Close" onClick={close}>
            ✕
          </button>
        )}
      </div>
      {dock && (
        <div className="emoji-search-wrap">
          <input
            id="emoji-search"
            className="emoji-search"
            autoComplete="off"
            spellCheck={false}
            placeholder="Search emoji…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
      )}
      <div
        ref={body}
        className={dock ? "emoji-dock-body" : "emoji-hover-body"}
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
            <Grid symbols={results.map(({ e }) => e)} choose={choose} />
          ) : (
            <div className="emoji-no-results">No results</div>
          )
        ) : (
          categories.map((category, i) => (
            <div key={category.name} className="emoji-section" data-section={i}>
              <div className="emoji-section-label">{category.name}</div>
              <Grid symbols={category.emojis} choose={choose} />
            </div>
          ))
        )}
      </div>
    </div>,
    document.body,
  );
}

export default function EmojiPicker({ editor, caret, disabled }) {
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
  const [position, setPosition] = useState(null);
  useLayoutEffect(() => {
    if (!mode) return;
    function place() {
      const rect = button.current.getBoundingClientRect();
      const chat = button.current.closest(".chat-main").getBoundingClientRect();
      const fits = dock && chat.right + 296 <= innerWidth;
      setPosition({
        left: fits ? chat.right + 8 : Math.max(8, rect.right - 288),
        top: dock ? chat.top : Math.max(8, rect.top - 348),
        height: dock ? (fits ? chat.height : rect.top - chat.top - 8) : undefined,
      });
    }
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [mode, dock]);
  return (
    <>
      <button
        className="attach-btn emoji-btn"
        type="button"
        id="emoji-btn"
        ref={button}
        title="Emoji"
        disabled={disabled}
        onMouseEnter={() => {
          stay();
          if (!dock && !disabled) setMode("hover");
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
          position={position}
          close={() => setMode(null)}
          onEnter={stay}
          onLeave={hideLater}
          choose={(symbol) => {
            insertEmoji(editor.current, symbol, caret.current);
            caret.current = null;
          }}
        />
      )}
    </>
  );
}
