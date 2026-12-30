CREATE TYPE autoplay_mode AS ENUM ('all', 'trusted', 'none');

ALTER TABLE users
    ADD COLUMN message_autoplay autoplay_mode NOT NULL DEFAULT 'trusted',
    ADD COLUMN post_autoplay autoplay_mode NOT NULL DEFAULT 'trusted';

CREATE TABLE trusted_authors (
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    author_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    PRIMARY KEY (user_id, author_id),
    CHECK (user_id <> author_id)
);

CREATE INDEX trusted_authors_by_author ON trusted_authors (author_id);
