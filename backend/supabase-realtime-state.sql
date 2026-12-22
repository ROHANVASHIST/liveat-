-- Persisted state for realtime features that previously lived in server memory.
-- Run after setup-all.sql. The backend uses the service-role key, so RLS is
-- defense-in-depth for direct client access.

CREATE TABLE IF NOT EXISTS saved_messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  content TEXT,
  sender_name TEXT,
  room_id TEXT,
  saved_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  UNIQUE (user_id, message_id)
);

CREATE TABLE IF NOT EXISTS pinned_conversations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id TEXT NOT NULL,
  conversation_id TEXT NOT NULL,
  conversation_name TEXT,
  pinned_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  UNIQUE (user_id, conversation_id)
);

CREATE TABLE IF NOT EXISTS room_mutes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id TEXT NOT NULL,
  room_id TEXT NOT NULL,
  muted BOOLEAN DEFAULT true,
  duration TEXT DEFAULT 'always',
  muted_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  UNIQUE (user_id, room_id)
);

CREATE TABLE IF NOT EXISTS message_reminders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  content TEXT,
  sender_name TEXT,
  room_id TEXT,
  remind_at TIMESTAMP WITH TIME ZONE NOT NULL,
  delivered BOOLEAN DEFAULT false,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  UNIQUE (user_id, message_id)
);

CREATE TABLE IF NOT EXISTS user_statuses (
  user_id TEXT PRIMARY KEY,
  status TEXT DEFAULT 'online',
  status_text TEXT DEFAULT '',
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_saved_messages_user ON saved_messages(user_id);
CREATE INDEX IF NOT EXISTS idx_pinned_conversations_user ON pinned_conversations(user_id);
CREATE INDEX IF NOT EXISTS idx_message_reminders_due ON message_reminders(delivered, remind_at);

ALTER TABLE saved_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE pinned_conversations ENABLE ROW LEVEL SECURITY;
ALTER TABLE room_mutes ENABLE ROW LEVEL SECURITY;
ALTER TABLE message_reminders ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_statuses ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE
  t TEXT;
  owner_tables TEXT[] := ARRAY['saved_messages','pinned_conversations','room_mutes','message_reminders'];
BEGIN
  FOREACH t IN ARRAY owner_tables LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', 'Users manage own rows', t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR ALL USING (user_id = current_user_id()) WITH CHECK (user_id = current_user_id())', 'Users manage own rows', t);
  END LOOP;
END $$;

DROP POLICY IF EXISTS "Users manage own status" ON user_statuses;
CREATE POLICY "Users manage own status" ON user_statuses
  FOR ALL USING (user_id = current_user_id()) WITH CHECK (user_id = current_user_id());
