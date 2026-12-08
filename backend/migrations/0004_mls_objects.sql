CREATE TABLE mls_objects (
    group_id UUID REFERENCES mls_groups(id) ON DELETE CASCADE,
    object_id UUID NOT NULL,
    owner_id UUID NOT NULL REFERENCES users(id),
    digest BYTEA NOT NULL,
    byte_count INTEGER NOT NULL,
    PRIMARY KEY (group_id, object_id)
);
