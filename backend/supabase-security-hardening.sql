-- LiveAt security hardening: real Row Level Security policies.
--
-- The backend uses the Supabase service-role key and therefore bypasses RLS;
-- RLS protects data from direct client access with the anon/publishable key.
-- Run this after the base schema and feature migrations.

-- ---------------------------------------------------------------------------
-- Roles
-- ---------------------------------------------------------------------------
ALTER TABLE users ADD COLUMN IF NOT EXISTS role TEXT NOT NULL DEFAULT 'user';
CREATE INDEX IF NOT EXISTS idx_users_role ON users(role);

-- Existing policies referenced current_user_id() without it existing.
-- Keep it TEXT so it can be compared with the TEXT user_id columns.
CREATE OR REPLACE FUNCTION current_user_id() RETURNS TEXT
LANGUAGE sql STABLE AS $$ SELECT auth.uid()::text $$;

-- ---------------------------------------------------------------------------
-- Enable RLS everywhere we know about
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  t TEXT;
  known_tables TEXT[] := ARRAY[
    'users','rooms','messages','message_reactions','group_members',
    'status_updates','pinned_messages','user_blocks','notification_settings',
    'notifications','analytics_snapshots','voice_messages','message_edits',
    'broadcast_lists','broadcast_recipients','starred_messages',
    'forwarded_messages','live_locations','two_factor_settings',
    'active_sessions','privacy_settings','media_settings','chat_auto_delete',
    'message_reports','security_logs','bookmarks','chat_folders','folder_rooms',
    'scheduled_messages','tasks','events','polls','poll_votes','themes',
    'devices','message_read_receipts','failed_login_attempts','security_audit_log',
    'saved_messages','pinned_conversations','user_statuses','call_history'
  ];
BEGIN
  FOREACH t IN ARRAY known_tables LOOP
    IF to_regclass('public.' || t) IS NOT NULL THEN
      EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    END IF;
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------
-- users
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS "Users can read all users" ON users;
DROP POLICY IF EXISTS "Users can update own profile" ON users;
DROP POLICY IF EXISTS "Users can insert own profile" ON users;
CREATE POLICY "Authenticated can read users" ON users
  FOR SELECT USING (auth.role() = 'authenticated');
CREATE POLICY "Users can update own profile" ON users
  FOR UPDATE USING (auth.uid() = id) WITH CHECK (auth.uid() = id);
CREATE POLICY "Users can insert own profile" ON users
  FOR INSERT WITH CHECK (auth.uid() = id);

-- ---------------------------------------------------------------------------
-- rooms: readable by any signed-in user, created by signed-in users
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS "Anyone can read rooms" ON rooms;
DROP POLICY IF EXISTS "Authenticated users can create rooms" ON rooms;
CREATE POLICY "Authenticated can read rooms" ON rooms
  FOR SELECT USING (auth.role() = 'authenticated');
CREATE POLICY "Authenticated can create rooms" ON rooms
  FOR INSERT WITH CHECK (auth.role() = 'authenticated');

-- ---------------------------------------------------------------------------
-- messages: clients may read and insert their own messages only.
-- Updates/deletes are server-side (service role).
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS "Anyone can read messages" ON messages;
DROP POLICY IF EXISTS "Authenticated users can create messages" ON messages;
CREATE POLICY "Authenticated can read messages" ON messages
  FOR SELECT USING (auth.role() = 'authenticated');
CREATE POLICY "Users insert own messages" ON messages
  FOR INSERT WITH CHECK (sender_id = current_user_id());

-- ---------------------------------------------------------------------------
-- message_reactions
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS "Anyone can read reactions" ON message_reactions;
DROP POLICY IF EXISTS "Authenticated users can create reactions" ON message_reactions;
CREATE POLICY "Authenticated can read reactions" ON message_reactions
  FOR SELECT USING (auth.role() = 'authenticated');
CREATE POLICY "Users manage own reactions" ON message_reactions
  FOR INSERT WITH CHECK (user_id = current_user_id());
DROP POLICY IF EXISTS "Users delete own reactions" ON message_reactions;
CREATE POLICY "Users delete own reactions" ON message_reactions
  FOR DELETE USING (user_id = current_user_id());

-- ---------------------------------------------------------------------------
-- status_updates
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS "Anyone can read status updates" ON status_updates;
DROP POLICY IF EXISTS "Authenticated users can create status updates" ON status_updates;
CREATE POLICY "Authenticated can read statuses" ON status_updates
  FOR SELECT USING (auth.role() = 'authenticated');
CREATE POLICY "Users insert own statuses" ON status_updates
  FOR INSERT WITH CHECK (user_id = current_user_id());
DROP POLICY IF EXISTS "Users delete own statuses" ON status_updates;
CREATE POLICY "Users delete own statuses" ON status_updates
  FOR DELETE USING (user_id = current_user_id());

-- ---------------------------------------------------------------------------
-- pinned_messages
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS "Anyone can read pinned messages" ON pinned_messages;
DROP POLICY IF EXISTS "Users can pin/unpin messages" ON pinned_messages;
DROP POLICY IF EXISTS "Users can unpin messages" ON pinned_messages;
CREATE POLICY "Authenticated can read pins" ON pinned_messages
  FOR SELECT USING (auth.role() = 'authenticated');
CREATE POLICY "Users create own pins" ON pinned_messages
  FOR INSERT WITH CHECK (pinned_by = current_user_id());
CREATE POLICY "Users delete own pins" ON pinned_messages
  FOR DELETE USING (pinned_by = current_user_id());

-- ---------------------------------------------------------------------------
-- user_blocks
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS "Users can manage their blocks" ON user_blocks;
DROP POLICY IF EXISTS "Users can block others" ON user_blocks;
DROP POLICY IF EXISTS "Users can unblock" ON user_blocks;
CREATE POLICY "Users read own blocks" ON user_blocks
  FOR SELECT USING (blocker_id = current_user_id());
CREATE POLICY "Users create own blocks" ON user_blocks
  FOR INSERT WITH CHECK (blocker_id = current_user_id());
CREATE POLICY "Users delete own blocks" ON user_blocks
  FOR DELETE USING (blocker_id = current_user_id());

-- ---------------------------------------------------------------------------
-- notification_settings / notifications
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS "Users can read own notification settings" ON notification_settings;
DROP POLICY IF EXISTS "Users can update own notification settings" ON notification_settings;
DROP POLICY IF EXISTS "Users can create own notification settings" ON notification_settings;
CREATE POLICY "Users read own notification settings" ON notification_settings
  FOR SELECT USING (user_id = current_user_id());
CREATE POLICY "Users update own notification settings" ON notification_settings
  FOR UPDATE USING (user_id = current_user_id()) WITH CHECK (user_id = current_user_id());
CREATE POLICY "Users create own notification settings" ON notification_settings
  FOR INSERT WITH CHECK (user_id = current_user_id());

DROP POLICY IF EXISTS "Users can read own notifications" ON notifications;
DROP POLICY IF EXISTS "System can create notifications" ON notifications;
DROP POLICY IF EXISTS "Users can update own notifications" ON notifications;
CREATE POLICY "Users read own notifications" ON notifications
  FOR SELECT USING (user_id = current_user_id());
CREATE POLICY "Users update own notifications" ON notifications
  FOR UPDATE USING (user_id = current_user_id()) WITH CHECK (user_id = current_user_id());
CREATE POLICY "Users delete own notifications" ON notifications
  FOR DELETE USING (user_id = current_user_id());

-- ---------------------------------------------------------------------------
-- analytics_snapshots: read-only for clients, written by the server
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS "Anyone can read analytics" ON analytics_snapshots;
DROP POLICY IF EXISTS "System can write analytics" ON analytics_snapshots;
CREATE POLICY "Authenticated can read analytics" ON analytics_snapshots
  FOR SELECT USING (auth.role() = 'authenticated');

-- ---------------------------------------------------------------------------
-- Per-user tables (guard each one that exists)
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  entry RECORD;
  per_user_tables TEXT[] := ARRAY[
    'bookmarks','chat_folders','privacy_settings','media_settings',
    'two_factor_settings','active_sessions','notification_settings',
    'themes','devices','saved_messages','user_statuses'
  ];
  t TEXT;
BEGIN
  FOREACH t IN ARRAY per_user_tables LOOP
    IF to_regclass('public.' || t) IS NULL THEN CONTINUE; END IF;
    IF NOT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = t AND column_name = 'user_id'
    ) THEN CONTINUE; END IF;
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', 'Users manage own rows (select)', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', 'Users manage own rows (insert)', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', 'Users manage own rows (update)', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', 'Users manage own rows (delete)', t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT USING (user_id = current_user_id())', 'Users manage own rows (select)', t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR INSERT WITH CHECK (user_id = current_user_id())', 'Users manage own rows (insert)', t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR UPDATE USING (user_id = current_user_id()) WITH CHECK (user_id = current_user_id())', 'Users manage own rows (update)', t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR DELETE USING (user_id = current_user_id())', 'Users manage own rows (delete)', t);
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------
-- Notes
-- ---------------------------------------------------------------------------
-- * The service-role key used by backend/ bypasses RLS by design; keep the
--   server-side authorization checks as the primary control.
-- * Tables with a different owner column (e.g. chat_folders.user_id,
--   scheduled_messages.sender_id) should get a policy matching that column;
--   the loop above covers tables that use `user_id`.
