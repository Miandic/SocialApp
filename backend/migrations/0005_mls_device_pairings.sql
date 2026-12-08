CREATE TABLE mls_device_pairings (
    account_id UUID NOT NULL REFERENCES mls_directories(account_id) ON DELETE CASCADE,
    session_id UUID NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL,
    request BYTEA,
    approval BYTEA,
    PRIMARY KEY (account_id, session_id),
    CHECK (approval IS NULL OR request IS NOT NULL)
);
