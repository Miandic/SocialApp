CREATE TABLE plugin_likes (
    plugin_id UUID NOT NULL REFERENCES plugins(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    PRIMARY KEY (plugin_id, user_id)
);

CREATE INDEX plugin_likes_user ON plugin_likes(user_id);
