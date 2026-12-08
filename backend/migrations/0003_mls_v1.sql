CREATE TABLE mls_directories (
    account_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    device_id UUID NOT NULL UNIQUE,
    roster BYTEA NOT NULL
);

CREATE TABLE mls_groups (
    id UUID PRIMARY KEY,
    creator_id UUID NOT NULL REFERENCES users(id),
    direct_low UUID REFERENCES users(id),
    direct_high UUID REFERENCES users(id),
    creation JSONB NOT NULL,
    head BIGINT NOT NULL DEFAULT 0,
    UNIQUE (direct_low, direct_high)
);

CREATE TABLE mls_group_members (
    group_id UUID REFERENCES mls_groups(id) ON DELETE CASCADE,
    account_id UUID REFERENCES users(id) ON DELETE CASCADE,
    PRIMARY KEY (group_id, account_id)
);
CREATE INDEX mls_group_members_account ON mls_group_members (account_id, group_id);

CREATE TABLE mls_key_packages (
    account_id UUID REFERENCES mls_directories(account_id) ON DELETE CASCADE,
    reference BYTEA NOT NULL,
    message BYTEA NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL DEFAULT NOW() + INTERVAL '21 days',
    reserved_by UUID REFERENCES users(id),
    reservation UUID,
    group_id UUID REFERENCES mls_groups(id),
    PRIMARY KEY (account_id, reference),
    UNIQUE (account_id, reserved_by, reservation)
);
CREATE INDEX mls_key_packages_available ON mls_key_packages (account_id, expires_at)
    WHERE reservation IS NULL;

CREATE TABLE mls_events (
    group_id UUID REFERENCES mls_groups(id) ON DELETE CASCADE,
    sequence BIGINT NOT NULL,
    sender_id UUID NOT NULL REFERENCES users(id),
    frame_id UUID NOT NULL,
    ciphertext BYTEA NOT NULL,
    PRIMARY KEY (group_id, sequence),
    UNIQUE (group_id, frame_id)
);
