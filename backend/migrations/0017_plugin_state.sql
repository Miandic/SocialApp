-- An immutable document and its nested plugin.run path identify one session.
CREATE TABLE plugin_instances (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    post_id UUID REFERENCES posts ON DELETE CASCADE,
    message_id UUID REFERENCES messages ON DELETE CASCADE,
    path TEXT[] NOT NULL,
    created_by UUID NOT NULL,
    session JSONB NOT NULL,
    head BIGINT NOT NULL DEFAULT 0,
    dropped_through BIGINT NOT NULL DEFAULT 0,
    event_bytes INT NOT NULL DEFAULT 0,
    event_wire_bytes INT NOT NULL DEFAULT 0,
    event_count INT NOT NULL DEFAULT 0,
    CHECK (num_nonnulls(post_id, message_id) = 1),
    UNIQUE NULLS NOT DISTINCT (post_id, message_id, path)
);
CREATE INDEX plugin_message_instances ON plugin_instances(message_id) WHERE message_id IS NOT NULL;

-- NULL owner is shared. The empty key is reserved for the shared snapshot.
-- SQL NULL is a tombstone. JSON text preserves opaque values including escaped NUL.
CREATE TABLE plugin_values (
    instance_id BIGINT NOT NULL REFERENCES plugin_instances ON DELETE CASCADE,
    owner UUID REFERENCES users ON DELETE CASCADE,
    key TEXT NOT NULL,
    version BIGINT NOT NULL,
    payload TEXT,
    bytes INT NOT NULL,
    UNIQUE NULLS NOT DISTINCT (instance_id, owner, key)
);

-- Retain action receipts after clearing compacted or evicted payloads.
CREATE TABLE plugin_events (
    instance_id BIGINT NOT NULL REFERENCES plugin_instances ON DELETE CASCADE,
    seq BIGINT NOT NULL,
    user_id UUID NOT NULL,
    action_id UUID NOT NULL,
    payload TEXT,
    bytes INT NOT NULL,
    PRIMARY KEY (instance_id, seq),
    UNIQUE (instance_id, user_id, action_id)
);
CREATE INDEX plugin_live_events ON plugin_events(instance_id, seq) WHERE payload IS NOT NULL;
