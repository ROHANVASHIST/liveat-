-- Thread replies: messages that belong to a parent message.
-- Run after setup-all.sql.
ALTER TABLE messages
  ADD COLUMN IF NOT EXISTS thread_id UUID REFERENCES messages(id) ON DELETE CASCADE;

CREATE INDEX IF NOT EXISTS idx_messages_thread_id ON messages(thread_id);
