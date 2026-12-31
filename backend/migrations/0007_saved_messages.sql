-- NULL for ordinary chats. A user's devices share exactly one saved chat.
ALTER TABLE chats
    ADD COLUMN saved_owner_id UUID UNIQUE REFERENCES users(id) ON DELETE CASCADE,
    ADD CONSTRAINT saved_chat_is_private CHECK (saved_owner_id IS NULL OR NOT is_group);
