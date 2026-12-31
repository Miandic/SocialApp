import { t, locale } from "../shared/i18n.js";
import { useDraft } from "../composer/useDraft.js";
import { useMemo, useRef, useState } from "react";
import { decodeHTML } from "entities";
import { posts } from "../api.js";
import Composer from "../composer/Composer.jsx";
import { publishDocument, readDocument } from "../plugins/document.js";
import PublishedDocument from "../plugins/runtime/PublishedDocument.jsx";
import DocumentMenu from "../plugins/DocumentMenu.jsx";
import Avatar from "../shared/Avatar.jsx";
import { Text } from "../shared/Emoji.jsx";
import { readLink, splitAppLinks } from "../shared/links.js";
import { useResource, useSession, useTask } from "../shared/hooks.js";

function usePostDraft() {
  const composer = useDraft();
  const { navigate } = useSession();
  function edit(source) {
    if (!composer.editCopy(source)) return;
    if (composer.slot.field) window.scrollTo(0, 0);
    else navigate("feed");
  }
  return { composer, edit };
}

function PostComposer({ onPublish, composer }) {
  async function publish(body) {
    await posts.create(body.document ? { document: await publishDocument(body.document) } : body);
    onPublish();
  }

  return <Composer post {...composer} send={publish} />;
}

function postBody(post) {
  const source = readDocument(post.document);
  if (!source) return { parts: splitAppLinks(post.content) };

  // A text-only plugin can contain app links that need the host's router.
  // Never interpret plugin markup in the host or substitute the truncated preview.
  if (!source.css && !source.js) {
    const text = source.html.replace(/<br(?: data-df="[\w-]+")?>/g, "\n");
    if (!text.includes("<")) {
      const parts = splitAppLinks(decodeHTML(text));
      if (parts.length > 1) return { parts };
    }
  }
  return { source };
}

function PostText({ parts }) {
  return parts.map((part, i) => {
    if (i % 2 === 0) return <Text key={i} text={part} />;
    const link = readLink(new URL(part).hash);
    return (
      <a key={i} href={part} className="plugin-link" onClick={(event) => event.stopPropagation()}>
        {link.page === "profile" ? "@" + link.params.username : t("Open plugin ↗")}
      </a>
    );
  });
}

function PostCard({ post, detail, onDelete, onEdit, username }) {
  const { user, navigate, trust } = useSession();
  const actions = useRef(null);
  const [menu, setMenu] = useState(null);
  const { author, id } = post;
  const mine = author.id === user.id;
  const { source, parts } = useMemo(() => postBody(post), [post]);
  const authorName = author.display_name || author.username;
  const { busy, run, error } = useTask();
  // A refresh started before this mutation may arrive after it completes.
  const [like, setLike] = useState(null);
  const { is_liked, like_count } = like ?? post;
  const open = () => navigate("post", { id, username });

  function toggleLike() {
    run(async () => {
      const result = await (is_liked ? posts.unlike(id) : posts.like(id));
      setLike({ is_liked: !is_liked, like_count: result.like_count });
    }, t("Couldn’t update your like. Try again."));
  }

  function remove(event) {
    if (!confirm(t("Delete this post?"))) return;
    const button = event.currentTarget;
    run(async () => {
      await posts.delete(id);
      if (button.isConnected) onDelete(id);
    }, t("Delete failed"));
  }

  return (
    <article className="post-card" data-post-id={id}>
      <div className="post-author">
        <Avatar small profile={author} />
        <div className="post-byline">
          <strong>
            <button
              className="user-link view-control"
              data-user={author.username}
              onClick={() => navigate("profile", { username: author.username })}
            >
              {authorName}
            </button>
          </strong>
          <span>@{author.username}</span>
          <time dateTime={post.created_at}>
            {new Date(post.created_at).toLocaleString(locale, {
              dateStyle: "medium",
              timeStyle: "short",
            })}
          </time>
        </div>
      </div>
      <div className="post-content" data-id={id}>
        {source ? (
          <PublishedDocument
            source={source}
            title={t("Interactive post")}
            documentKey={`post:${user.id}:${id}`}
            autoRun={trust.canRun("posts", author.id)}
            actionsRef={actions}
            onMenu={(point) => setMenu(point && { ...point, source, actions: actions.current })}
          />
        ) : (
          <div className="post-body" onClick={detail ? undefined : open}>
            <PostText parts={parts} />
          </div>
        )}
      </div>
      {menu && <DocumentMenu menu={menu} close={() => setMenu(null)} onEdit={onEdit} />}
      {post.media_urls?.length > 0 && (
        <div className="media-grid">
          {post.media_urls.map((url, i) =>
            /\.(mp4|webm|mov)(\?|$)/i.test(url) ? (
              <video key={i} src={url} controls className="media-item" />
            ) : (
              <img key={i} src={url} alt="" className="media-item" />
            ),
          )}
        </div>
      )}
      <div className="post-actions">
        <button
          data-action="like"
          data-id={id}
          data-liked={is_liked}
          aria-disabled={busy}
          onClick={toggleLike}
        >
          {is_liked ? t("Unlike") : t("Like")} ({like_count})
        </button>
        {!detail && (
          <button data-action="open" data-id={id} aria-label={t("View post by {name}", { name: authorName })} onClick={open}>
            {t("View")}
          </button>
        )}
        {mine && (
          <button
            data-action="delete"
            data-id={id}
            className="btn-link-danger"
            aria-disabled={busy}
            onClick={remove}
          >
            {t("Delete")}
          </button>
        )}
      </div>
      <p className={"post-feedback" + (error ? " error-msg" : "")} role="status" data-like-feedback="">
        {t(error)}
      </p>
    </article>
  );
}

function LoadStatus({ id, error, loading, text, retry }) {
  return (
    <div className="feed-state">
      <p id={id + "-status"} role="status" className={error ? "error-msg" : ""}>
        {text}
      </p>
      {error && (
        <button id={id + "-retry"} className="view-control" disabled={loading} onClick={retry}>
          {t("Retry")}
        </button>
      )}
    </div>
  );
}

export function Feed({ username }) {
  const { data = [], error, loading, reload } = useResource(username ? posts.byAuthor : posts.feed, username);
  const { composer, edit } = usePostDraft();
  const list = useRef(null);
  const [deleted, setDeleted] = useState(new Set());
  const [older, setOlder] = useState([]);
  const [end, setEnd] = useState(false);
  const more = useTask();
  // Deleting a post can move the first item of the next page into the refreshed page.
  const all = older.length ? [...new Map([...data, ...older].map((post) => [post.id, post])).values()] : data;
  const visible = all.filter((post) => !deleted.has(post.id));
  const status = error
    ? visible.length
      ? t("Couldn’t refresh posts.")
      : t("Couldn’t load posts.")
    : loading
      ? visible.length
        ? t("Refreshing posts…")
        : t("Loading posts…")
      : visible.length
        ? ""
        : username ? t("No posts yet") : t("No posts yet. Write a post or follow someone to see their posts here.");

  function loadMore() {
    more.run(async () => {
      const page = await posts.byAuthor(username, all.at(-1).created_at);
      setOlder((prev) => [...prev, ...page]);
      setEnd(page.length < posts.pageSize);
    });
  }

  function refresh(id) {
    if (id) setDeleted((prev) => new Set(prev).add(id));
    list.current.focus({ preventScroll: true });
    reload();
  }

  return (
    <>
      {!username && <PostComposer composer={composer} onPublish={reload} />}
      <section id="feed-list" ref={list} aria-label={t("Posts")} tabIndex={-1}>
        <LoadStatus id="feed" error={error} loading={loading} text={status} retry={() => refresh()} />
        <div id="feed-items" aria-busy={loading}>
          {visible.map((post) => (
            <PostCard key={post.id} post={post} onEdit={edit} onDelete={refresh} username={username} />
          ))}
        </div>
        {username && data.length === posts.pageSize && !end && (
          <button type="button" className="btn btn-outline" disabled={more.busy} onClick={loadMore}>
            {t("Show more")}
          </button>
        )}
        {more.error && <p role="alert" className="error-msg">{t(more.error)}</p>}
      </section>
    </>
  );
}

export function PostPage({ id, username }) {
  const { navigate } = useSession();
  const { data, error, loading, reload } = useResource(posts.get, id);
  const { edit } = usePostDraft();
  const back = () => username ? navigate("profile", { username }) : navigate("feed");
  return (
    <div>
      <button className="back-link view-control" id="back-link" onClick={back}>
        ← {t("Back")}
      </button>
      <LoadStatus
        id="post-view"
        {...{ loading, error }}
        retry={reload}
        text={error ? t("Couldn’t load post.") : loading ? t("Loading post…") : ""}
      />
      <section id="post-view" aria-label={t("Post details")} tabIndex={-1}>
        {data && <PostCard detail post={data} onEdit={edit} onDelete={back} />}
      </section>
    </div>
  );
}
