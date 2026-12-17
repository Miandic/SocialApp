CREATE TABLE mls_additional_devices (
    account_id UUID PRIMARY KEY REFERENCES mls_directories(account_id) ON DELETE CASCADE,
    device_id UUID NOT NULL UNIQUE,
    publication JSONB NOT NULL
);

CREATE TABLE mls_device_packages (
    device_id UUID REFERENCES mls_additional_devices(device_id) ON DELETE CASCADE,
    reference BYTEA NOT NULL,
    message BYTEA NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL DEFAULT NOW() + INTERVAL '21 days',
    reservation UUID,
    group_id UUID REFERENCES mls_groups(id),
    PRIMARY KEY (device_id, reference),
    UNIQUE (device_id, reservation)
);

ALTER TABLE mls_groups ADD COLUMN epoch BIGINT NOT NULL DEFAULT 1;
ALTER TABLE mls_events ADD COLUMN epoch BIGINT NOT NULL DEFAULT 1;
ALTER TABLE mls_events ADD COLUMN sender_device UUID;
ALTER TABLE mls_events ADD COLUMN addition JSONB;
ALTER TABLE mls_events ADD COLUMN target_device UUID;
CREATE UNIQUE INDEX mls_events_device_welcome ON mls_events (target_device, group_id)
    WHERE target_device IS NOT NULL;
