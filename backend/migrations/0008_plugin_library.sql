CREATE TABLE plugins (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    author_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name VARCHAR(80) NOT NULL CHECK (btrim(name) <> ''),
    description VARCHAR(2000) NOT NULL DEFAULT '',
    cover TEXT NOT NULL DEFAULT '',
    draft JSONB,
    revision INT NOT NULL DEFAULT 1,
    published_at TIMESTAMPTZ,
    deleted_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    -- Old browser templates have a per-account UUID. Retries must not create another plugin.
    import_id UUID,
    UNIQUE (author_id, import_id)
);

CREATE TABLE plugin_versions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    plugin_id UUID NOT NULL REFERENCES plugins(id) ON DELETE CASCADE,
    version INT NOT NULL CHECK (version > 0),
    stable BOOLEAN NOT NULL DEFAULT false,
    kind TEXT NOT NULL CHECK (kind IN ('Inline', 'Block', 'Modifier')),
    html TEXT NOT NULL,
    css TEXT NOT NULL,
    js TEXT NOT NULL,
    uniforms JSONB NOT NULL CHECK (jsonb_typeof(uniforms) = 'array'),
    resources TEXT[] NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (plugin_id, version),
    UNIQUE (plugin_id, id),
    CHECK (octet_length(html) + octet_length(css) + octet_length(js) <= 65536)
);

-- A release is a snapshot. Only its stability label can change.
CREATE FUNCTION check_plugin_version_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF (to_jsonb(NEW) - 'stable') IS DISTINCT FROM (to_jsonb(OLD) - 'stable') THEN
        RAISE EXCEPTION 'Released plugin versions are immutable';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER plugin_version_immutable BEFORE UPDATE ON plugin_versions
    FOR EACH ROW EXECUTE FUNCTION check_plugin_version_update();

CREATE TABLE plugin_library (
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    plugin_id UUID NOT NULL,
    version_id UUID NOT NULL,
    is_favorite BOOLEAN NOT NULL DEFAULT false,
    added_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_used_at TIMESTAMPTZ,
    PRIMARY KEY (user_id, plugin_id),
    FOREIGN KEY (plugin_id, version_id) REFERENCES plugin_versions(plugin_id, id) ON DELETE CASCADE
);

CREATE INDEX plugin_library_version ON plugin_library(plugin_id, version_id);
