-- The random object key is never reused, even if the same bytes are uploaded
-- again while an old S3 deletion is pending. NULL denotes the public namespace.
CREATE TABLE media_resources (
    id UUID PRIMARY KEY,
    chat_id UUID REFERENCES chats ON DELETE CASCADE,
    digest BYTEA NOT NULL CHECK (octet_length(digest) = 32),
    byte_size INTEGER NOT NULL CHECK (
        CASE WHEN chat_id IS NULL THEN byte_size BETWEEN 0 AND 209715200
             ELSE byte_size BETWEEN 16 AND 209715216 END),
    ref_count BIGINT NOT NULL DEFAULT 0 CHECK (ref_count >= 0),
    UNIQUE NULLS NOT DISTINCT (chat_id, digest)
);

-- A deduplicated upload can have several independent prospective authors.
CREATE TABLE media_uploads (
    resource_id UUID REFERENCES media_resources ON DELETE CASCADE,
    user_id UUID REFERENCES users ON DELETE CASCADE,
    expires_at TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (resource_id, user_id)
);
CREATE INDEX media_upload_expiry ON media_uploads(expires_at);

CREATE TABLE media_links (
    resource_id UUID NOT NULL REFERENCES media_resources ON DELETE CASCADE,
    post_id UUID REFERENCES posts ON DELETE CASCADE,
    message_id UUID REFERENCES messages ON DELETE CASCADE,
    version_id UUID REFERENCES plugin_versions ON DELETE CASCADE,
    draft_id UUID REFERENCES plugins ON DELETE CASCADE,
    CHECK (num_nonnulls(post_id, message_id, version_id, draft_id) = 1),
    UNIQUE (post_id, resource_id),
    UNIQUE (message_id, resource_id),
    UNIQUE (version_id, resource_id),
    UNIQUE (draft_id, resource_id)
);
CREATE INDEX media_links_by_resource ON media_links(resource_id);

-- Keep a durable deletion job across crashes, failed PUT transactions and
-- transient S3 failures. The worker only sees committed jobs.
CREATE TABLE media_deletions (
    id UUID PRIMARY KEY,
    due_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE FUNCTION queue_media_deletion() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    INSERT INTO media_deletions(id) VALUES (OLD.id);
    RETURN OLD;
END $$;
CREATE TRIGGER media_deleted AFTER DELETE ON media_resources
    FOR EACH ROW EXECUTE FUNCTION queue_media_deletion();

CREATE FUNCTION count_media_link() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        UPDATE media_resources SET ref_count = ref_count + 1 WHERE id = NEW.resource_id;
    ELSE
        UPDATE media_resources SET ref_count = ref_count - 1 WHERE id = OLD.resource_id;
        -- The UPDATE serializes against all new links and upload leases.
        DELETE FROM media_resources WHERE id = OLD.resource_id AND ref_count = 0
            AND NOT EXISTS (SELECT FROM media_uploads WHERE resource_id = OLD.resource_id
                            AND expires_at > now());
    END IF;
    RETURN NULL;
END $$;
CREATE TRIGGER media_link_changed AFTER INSERT OR DELETE ON media_links
    FOR EACH ROW EXECUTE FUNCTION count_media_link();

-- A soft-deleted release is still usable in libraries that pinned it.
CREATE FUNCTION release_unpinned_media(plugin UUID) RETURNS void LANGUAGE sql AS $$
    DELETE FROM media_links l USING plugin_versions v, plugins p
    WHERE p.id = plugin AND p.deleted_at IS NOT NULL AND v.plugin_id = p.id
        AND l.version_id = v.id
        AND NOT EXISTS (SELECT FROM plugin_library b WHERE b.plugin_id = p.id AND b.version_id = v.id)
$$;
CREATE FUNCTION unpin_media() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    PERFORM release_unpinned_media(OLD.plugin_id);
    RETURN NULL;
END $$;
CREATE TRIGGER media_unpinned AFTER DELETE ON plugin_library
    FOR EACH ROW EXECUTE FUNCTION unpin_media();

-- Lifetime alone grants no permission. In particular a public asset surviving
-- exclusively in messages requires an explicit matching chat and membership.
CREATE FUNCTION readable_media(resource UUID, viewer UUID, chat UUID, preview BOOLEAN)
RETURNS boolean LANGUAGE sql STABLE AS $$
    SELECT EXISTS (
        SELECT FROM media_resources r WHERE r.id = resource
          AND (r.chat_id IS NULL OR r.chat_id = chat)
          AND (chat IS NULL OR EXISTS (SELECT FROM chat_members WHERE chat_id = chat AND user_id = viewer))
          AND (
            (preview AND r.chat_id IS NOT DISTINCT FROM chat AND EXISTS (
                SELECT FROM media_uploads WHERE resource_id = resource AND user_id = viewer AND expires_at > now()))
            OR EXISTS (
                SELECT FROM media_links l WHERE l.resource_id = resource AND (
                    l.post_id IS NOT NULL
                    OR EXISTS (SELECT FROM plugin_versions v JOIN plugins p ON p.id = v.plugin_id
                        WHERE v.id = l.version_id AND (p.deleted_at IS NULL OR EXISTS (
                            SELECT FROM plugin_library b WHERE b.version_id = v.id AND b.user_id = viewer)))
                    OR EXISTS (SELECT FROM messages m WHERE m.id = l.message_id AND m.chat_id = chat)
                    OR (preview AND chat IS NULL AND EXISTS (
                        SELECT FROM plugins p WHERE p.id = l.draft_id AND p.author_id = viewer))
                )
            )
          )
    )
$$;
