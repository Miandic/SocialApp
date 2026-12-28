-- Existing posts retain their original content and attachments.
ALTER TABLE posts ADD COLUMN document JSONB;
