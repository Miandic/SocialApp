-- Every release is accessible by ID. Drafts stay on the author-only path.
ALTER TABLE plugins DROP COLUMN published_at;
