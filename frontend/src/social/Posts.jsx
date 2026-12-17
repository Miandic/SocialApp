import { useRef, useState } from "react";
import { media, posts } from "../api.js";
import Avatar from "../shared/Avatar.jsx";
import { Text } from "../shared/Emoji.jsx";
import { useResource, useSession, useTask } from "../shared/hooks.js";

function PostComposer({ onPublish }) {
  const { busy, error, run, setError } = useTask();
  const [files, setFiles] = useState([]);
  const [content, setContent] = useState("");
  const input = useRef(null);
  const attachments = useRef(null);
  const uploaded = useRef(null);
  const [invalid, setInvalid] = useState(false);

  function publish(event) {
    event.preventDefault();
    if (!content.trim()) {
      setInvalid(true);
      setError(files.length ? "Add a caption to post." : "Write something before posting.");
      input.current.focus();
      return;
    }
    run(async () => {
      // Keep successful uploads if publishing the post fails.
      if (files.length && !uploaded.current) {
        uploaded.current = (await media.upload(files)).map((item) => item.url);
      }
      if (!input.current) return;
      await posts.create({ content, media_urls: uploaded.current ?? [] });
      if (!input.current) return;
      attachments.current.value = "";
      uploaded.current = null;
      setFiles([]);
      setContent("");
      onPublish();
    }, "Couldn’t publish the post. Try again.");
  }

  return (
    <form id="post-form" className="post-composer" onSubmit={publish}>
      <label className="visually-hidden" htmlFor="post-content">
        Write a post
      </label>
      <textarea
        id="post-content"
        name="content"
        rows={3}
        ref={input}
        value={content}
        placeholder="What's on your mind?"
        aria-invalid={invalid}
        readOnly={busy}
        onChange={(event) => {
          setContent(event.target.value);
          setError("");
          setInvalid(false);
        }}
      />
      <div className="composer-actions">
        <button
          id="post-attach"
          className="btn btn-outline btn-sm"
          type="button"
          disabled={busy}
          aria-describedby="post-files-info"
          onClick={() => attachments.current.click()}
        >
          Attach
        </button>
        <input
          type="file"
          name="files"
          multiple
          accept="image/*,video/*"
          hidden
          id="post-files"
          ref={attachments}
          onChange={(event) => {
            uploaded.current = null;
            setFiles(Array.from(event.target.files));
            setError("");
          }}
        />
        <button className="btn btn-sm" type="submit" aria-disabled={busy}>
          Post
        </button>
      </div>
      <p className="post-feedback" id="post-files-info" role="status">
        {files.length > 0 &&
          `${files.length} file${files.length > 1 ? "s" : ""} selected.${content.trim() ? "" : " Add a caption to post."}`}
      </p>
      <p id="post-feedback" role="status" className={"post-feedback" + (error ? " error-msg" : "")}>
        {error ||
          (busy && (files.length && !uploaded.current ? "Uploading attachments…" : "Publishing post…"))}
      </p>
    </form>
  );
}

function PostCard({ post, detail, onDelete }) {
  const { user, navigate } = useSession();
  const { author, id } = post;
  const authorName = author.display_name || author.username;
  const { busy, run, error } = useTask();
  // A refresh started before this mutation may arrive after it completes.
  const [like, setLike] = useState(null);
  const { is_liked, like_count } = like ?? post;
  const open = () => navigate("post", { id });

  function toggleLike() {
    run(async () => {
      const result = await (is_liked ? posts.unlike(id) : posts.like(id));
      setLike({ is_liked: !is_liked, like_count: result.like_count });
    }, "Couldn’t update your like. Try again.");
  }

  function remove(event) {
    if (!confirm("Delete this post?")) return;
    const button = event.currentTarget;
    run(async () => {
      await posts.delete(id);
      if (button.isConnected) onDelete(id);
    }, "Delete failed");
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
            {new Date(post.created_at).toLocaleString(undefined, {
              dateStyle: "medium",
              timeStyle: "short",
            })}
          </time>
        </div>
      </div>
      <div className="post-content post-body" data-id={id} onClick={detail ? undefined : open}>
        <Text text={post.content} />
      </div>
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
          {is_liked ? "Unlike" : "Like"} ({like_count})
        </button>
        {!detail && (
          <button data-action="open" data-id={id} aria-label={"View post by " + authorName} onClick={open}>
            View
          </button>
        )}
        {author.id === user.id && (
          <button
            data-action="delete"
            data-id={id}
            className="btn-link-danger"
            aria-disabled={busy}
            onClick={remove}
          >
            Delete
          </button>
        )}
      </div>
      <p className={"post-feedback" + (error ? " error-msg" : "")} role="status" data-like-feedback="">
        {error}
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
          Retry
        </button>
      )}
    </div>
  );
}

export function Feed() {
  const { data = [], error, loading, reload } = useResource(posts.feed);
  const list = useRef(null);
  const [deleted, setDeleted] = useState(new Set());
  const visible = data.filter((post) => !deleted.has(post.id));
  const status = error
    ? visible.length
      ? "Couldn’t refresh posts."
      : "Couldn’t load posts."
    : loading
      ? visible.length
        ? "Refreshing posts…"
        : "Loading posts…"
      : visible.length
        ? ""
        : "No posts yet. Write a post or follow someone to see their posts here.";

  function refresh(id) {
    if (id) setDeleted((prev) => new Set(prev).add(id));
    list.current.focus({ preventScroll: true });
    reload();
  }

  return (
    <>
      <PostComposer onPublish={reload} />
      <section id="feed-list" ref={list} aria-label="Posts" tabIndex={-1}>
        <LoadStatus id="feed" error={error} loading={loading} text={status} retry={() => refresh()} />
        <div id="feed-items" aria-busy={loading}>
          {visible.map((post) => (
            <PostCard key={post.id} post={post} onDelete={refresh} />
          ))}
        </div>
      </section>
    </>
  );
}

export function PostPage({ id }) {
  const { navigate } = useSession();
  const { data, error, loading, reload } = useResource(posts.get, id);
  const back = () => navigate("feed");
  return (
    <div>
      <button className="back-link view-control" id="back-link" onClick={back}>
        ← Back
      </button>
      <LoadStatus
        id="post-view"
        {...{ loading, error }}
        retry={reload}
        text={error ? "Couldn’t load post." : loading ? "Loading post…" : ""}
      />
      <section id="post-view" aria-label="Post" tabIndex={-1}>
        {data && <PostCard detail post={data} onDelete={back} />}
      </section>
    </div>
  );
}
