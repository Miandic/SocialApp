import { emojiUrl, splitEmoji } from "./emoji.js";

export function Emoji({ symbol, loading }) {
  return <img className="emoji" src={emojiUrl(symbol)} alt={symbol} draggable={false} loading={loading} />;
}

export function Text({ text }) {
  return splitEmoji(text).map((part, i) => (i % 2 ? <Emoji key={i} symbol={part} /> : part));
}
