import { Fragment, memo, useEffect } from "react";
import { Emoji, Text } from "../../shared/Emoji.jsx";
import { splitEmoji } from "../../shared/emoji.js";
import { parseContent } from "./parse.js";
import { GOOGLE_FONTS, loadGoogleFont, sizes } from "./styles.js";
import { FileCard, Media } from "./Media.jsx";

function Lines({ text }) {
  return text.split("\n").map((line, i) => (
    <Fragment key={i}>
      {i > 0 && <br />}
      <Text text={line} />
    </Fragment>
  ));
}

function LegacyAnimation({ text, effects, styles, offset, interval }) {
  const decoration = [
    styles.includes("underline") && "underline",
    styles.includes("strike") && "line-through",
  ]
    .filter(Boolean)
    .join(" ");
  const typeOnly = effects.length === 1 && effects[0] === "type";
  const chars = splitEmoji(text).flatMap((part, i) =>
    i % 2 ? [<Emoji key={i} symbol={part} />] : [...part],
  );
  return (
    <span className={"text-" + effects.join("-")}>
      {chars.map((char, i) => {
        if (char === "\n") return <br key={i} />;
        if (char === " ") return " ";
        const delay = Math.round((offset + i) * interval) + "ms";
        return (
          <span
            key={i}
            className={typeOnly ? "type-char" : undefined}
            style={{
              "--i": i,
              "--type-delay": delay,
              animationDelay: typeOnly ? delay : undefined,
              textDecoration: decoration || undefined,
            }}
          >
            {char}
          </span>
        );
      })}
    </span>
  );
}

function RichSpan({ text, styles, offset, interval }) {
  const effects = ["wave", "rainbow", "type"].filter((effect) => styles.includes(effect));
  const value = (key) => styles.find((style) => style.startsWith(key + ":"))?.slice(key.length + 1);
  const color = value("color");
  const size = sizes[value("size")];
  const font = value("font");
  useEffect(() => {
    if (font) loadGoogleFont(font);
  }, [font]);

  let result = <Lines text={text} />;
  if (effects.length) {
    result = <LegacyAnimation {...{ text, effects, styles, offset, interval }} />;
  } else {
    if (styles.includes("underline")) result = <u>{result}</u>;
    if (styles.includes("strike")) result = <s>{result}</s>;
  }
  if (styles.includes("bold")) result = <strong>{result}</strong>;
  if (styles.includes("mono")) result = <code className="text-mono">{result}</code>;
  if (color && /^#[\da-f]{3,8}$/i.test(color)) result = <span style={{ color }}>{result}</span>;
  if (GOOGLE_FONTS.includes(font))
    result = <span style={{ fontFamily: "'" + font + "',sans-serif" }}>{result}</span>;
  if (typeof size === "string") result = <span style={{ fontSize: size, lineHeight: 1.2 }}>{result}</span>;
  return result;
}

function RichText({ spans }) {
  const count = (span) => (span.styles.includes("type") ? [...span.text].length : 0);
  const length = spans.reduce((total, span) => total + count(span), 0);
  const interval = Math.min(60, 1800 / Math.max(1, length));
  let offset = 0;
  return spans.map((span, i) => {
    const start = offset;
    offset += count(span);
    return <RichSpan key={i} {...span} offset={start} interval={interval} />;
  });
}

export default memo(function MessageContent({ content }) {
  const value = parseContent(content);
  if (value.kind === "text") return <RichText spans={value.spans} />;
  if (value.kind === "file") return <FileCard item={value.file} />;
  const caption = value.caption && parseContent(value.caption);
  return (
    <>
      <Media items={value.items} />
      {caption?.spans && (
        <div className="msg-gallery-caption">
          <RichText spans={caption.spans} />
        </div>
      )}
    </>
  );
});
