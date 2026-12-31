import { t } from "../../shared/i18n.js";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { computeGalleryLayout } from "./gallery.js";
import { formatFileSize } from "./attachments.js";

export function FileCard({ item }) {
  const name = item.name || "file";
  return (
    <a className="msg-file" href={item.url} download={name} target="_blank" rel="noopener noreferrer">
      <div className="msg-file-icon">{name.split(".").pop().toUpperCase().slice(0, 6)}</div>
      <div className="msg-file-info">
        <div className="msg-file-name">{name}</div>
        <div className="msg-file-size">{formatFileSize(item.size)}</div>
      </div>
      <div className="msg-file-dl">↓</div>
    </a>
  );
}

function Preview({ item, flex, open }) {
  const [loaded, setLoaded] = useState(false);
  const video = item.mime?.startsWith("video/");
  const tile = flex != null;
  let classes = tile ? "gallery-tile" : "msg-media-wrap";
  if (video) classes += tile ? " gallery-tile-video" : " msg-video-wrap";
  if (video && item.gif_like && !tile) classes += " msg-gif-wrap";
  if (loaded) classes += " media-loaded";
  const style = tile ? { flex } : {};
  if (!tile && item.w && item.h) style.aspectRatio = item.w + "/" + item.h;
  if (item.thumb && !loaded) style.backgroundImage = 'url("' + item.thumb + '")';

  return (
    <div className={classes} style={style} onClick={open}>
      {!video ? (
        <img
          className={tile ? "gallery-tile-img" : "msg-media-img"}
          src={item.url}
          alt={item.name || ""}
          loading="lazy"
          onLoad={() => setLoaded(true)}
        />
      ) : item.gif_like ? (
        <video
          className={tile ? "gallery-tile-img" : "msg-gif-video"}
          src={item.url}
          autoPlay
          loop
          muted
          playsInline
          onLoadedData={() => setLoaded(true)}
        />
      ) : (
        <div className="msg-video-play">▶</div>
      )}
    </div>
  );
}

function FullSize({ item }) {
  const [loaded, setLoaded] = useState(false);
  const player = useRef(null);
  useLayoutEffect(() => {
    const video = player.current;
    return () => video?.pause();
  }, []);
  if (item.mime?.startsWith("video/"))
    return <video ref={player} className="lb-video" src={item.url} controls autoPlay playsInline />;
  return (
    <>
      {!loaded && item.thumb && <img className="lb-img-placeholder" src={item.thumb} alt="" />}
      <img className="lb-img" src={item.url} alt="" onLoad={() => setLoaded(true)} />
    </>
  );
}

function Lightbox({ items, selected, select }) {
  const multi = items.length > 1;
  useEffect(() => {
    function keydown(event) {
      if (event.key === "Escape") select(null);
      if (event.key === "ArrowLeft") select((i) => (i + items.length - 1) % items.length);
      if (event.key === "ArrowRight") select((i) => (i + 1) % items.length);
    }
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    document.addEventListener("keydown", keydown);
    return () => {
      document.body.style.overflow = overflow;
      document.removeEventListener("keydown", keydown);
    };
  }, [items.length, select]);

  return createPortal(
    <div id="lightbox" className="lightbox lb-open" role="dialog" aria-modal="true" aria-label={t("Media")}>
      <div className="lb-backdrop" onClick={() => select(null)} />
      <button className="lb-close" title={t("Close")} onClick={() => select(null)}>
        ×
      </button>
      {multi && (
        <button
          className="lb-nav lb-prev"
          title={t("Previous")}
          onClick={() => select((selected + items.length - 1) % items.length)}
        >
          ‹
        </button>
      )}
      <div className="lb-stage" id="lb-stage">
        <FullSize key={selected} item={items[selected]} />
      </div>
      {multi && (
        <button className="lb-nav lb-next" title={t("Next")} onClick={() => select((selected + 1) % items.length)}>
          ›
        </button>
      )}
      <div className="lb-counter" id="lb-counter">
        {multi && selected + 1 + " / " + items.length}
      </div>
    </div>,
    document.body,
  );
}

export function Media({ items }) {
  const [selected, select] = useState(null);
  return (
    <>
      {items.length === 1 ? (
        <Preview item={items[0]} open={() => select(0)} />
      ) : (
        <div className="msg-gallery">
          {computeGalleryLayout(items, 334).map(({ items: row, height, ars }, index) => (
            <div className="gallery-row" key={index} style={{ height }}>
              {row.map((item, i) => (
                <Preview item={item} key={i} flex={ars[i]} open={() => select(items.indexOf(item))} />
              ))}
            </div>
          ))}
        </div>
      )}
      {selected !== null && <Lightbox items={items} selected={selected} select={select} />}
    </>
  );
}
