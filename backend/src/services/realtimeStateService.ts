import { supabase } from '../lib/supabase';

interface SavedRecord {
  userId: string;
  messageId: string;
  content: string;
  senderName: string;
  roomId: string;
  savedAt: string;
}

interface PinnedRecord {
  userId: string;
  conversationId: string;
  conversationName: string;
  pinnedAt: string;
}

interface StatusRecord {
  userId: string;
  status: string;
  statusText: string;
}

interface ReminderRecord {
  userId: string;
  messageId: string;
  content: string;
  senderName: string;
  roomId: string;
  remindAt: string;
}

// In-memory fallback used until the optional tables exist (or if the database
// is unreachable), so the realtime features never stop working.
const memory = {
  saved: new Map<string, SavedRecord>(),
  pinned: new Map<string, PinnedRecord>(),
  statuses: new Map<string, StatusRecord>(),
  reminders: new Map<string, ReminderRecord>(),
};

const key = (userId: string, id: string) => `${userId}_${id}`;

function warn(what: string, error: { message?: string } | null) {
  if (error) console.warn(`${what} persistence unavailable:`, error.message);
}

export const realtimeStateService = {
  async saveMessage(record: Omit<SavedRecord, 'savedAt'>) {
    memory.saved.set(key(record.userId, record.messageId), { ...record, savedAt: new Date().toISOString() });
    try {
      const { error } = await supabase.from('saved_messages').upsert({
        user_id: record.userId,
        message_id: record.messageId,
        content: record.content,
        sender_name: record.senderName,
        room_id: record.roomId,
      }, { onConflict: 'user_id,message_id' });
      warn('saved_messages', error);
    } catch (error: any) {
      warn('saved_messages', error);
    }
  },

  async unsaveMessage(userId: string, messageId: string) {
    memory.saved.delete(key(userId, messageId));
    try {
      const { error } = await supabase.from('saved_messages').delete()
        .eq('user_id', userId).eq('message_id', messageId);
      warn('saved_messages', error);
    } catch (error: any) {
      warn('saved_messages', error);
    }
  },

  async getSaved(userId: string): Promise<SavedRecord[]> {
    try {
      const { data, error } = await supabase.from('saved_messages').select('*').eq('user_id', userId);
      if (error) throw error;
      return (data || []).map((row: any) => ({
        userId: row.user_id,
        messageId: row.message_id,
        content: row.content || '',
        senderName: row.sender_name || '',
        roomId: row.room_id || '',
        savedAt: row.saved_at,
      }));
    } catch (error: any) {
      warn('saved_messages', error);
      return [...memory.saved.values()].filter((r) => r.userId === userId);
    }
  },

  async pinConversation(record: Omit<PinnedRecord, 'pinnedAt'>) {
    memory.pinned.set(key(record.userId, record.conversationId), { ...record, pinnedAt: new Date().toISOString() });
    try {
      const { error } = await supabase.from('pinned_conversations').upsert({
        user_id: record.userId,
        conversation_id: record.conversationId,
        conversation_name: record.conversationName,
      }, { onConflict: 'user_id,conversation_id' });
      warn('pinned_conversations', error);
    } catch (error: any) {
      warn('pinned_conversations', error);
    }
  },

  async unpinConversation(userId: string, conversationId: string) {
    memory.pinned.delete(key(userId, conversationId));
    try {
      const { error } = await supabase.from('pinned_conversations').delete()
        .eq('user_id', userId).eq('conversation_id', conversationId);
      warn('pinned_conversations', error);
    } catch (error: any) {
      warn('pinned_conversations', error);
    }
  },

  async getPinned(userId: string): Promise<PinnedRecord[]> {
    try {
      const { data, error } = await supabase.from('pinned_conversations').select('*').eq('user_id', userId);
      if (error) throw error;
      return (data || []).map((row: any) => ({
        userId: row.user_id,
        conversationId: row.conversation_id,
        conversationName: row.conversation_name || '',
        pinnedAt: row.pinned_at,
      }));
    } catch (error: any) {
      warn('pinned_conversations', error);
      return [...memory.pinned.values()].filter((r) => r.userId === userId);
    }
  },

  async setStatus(userId: string, status: string, statusText: string) {
    memory.statuses.set(userId, { userId, status, statusText });
    try {
      const { error } = await supabase.from('user_statuses').upsert({
        user_id: userId,
        status,
        status_text: statusText,
        updated_at: new Date().toISOString(),
      }, { onConflict: 'user_id' });
      warn('user_statuses', error);
    } catch (error: any) {
      warn('user_statuses', error);
    }
  },

  async getStatus(userId: string): Promise<StatusRecord | null> {
    try {
      const { data, error } = await supabase.from('user_statuses').select('*').eq('user_id', userId).maybeSingle();
      if (error) throw error;
      if (!data) return memory.statuses.get(userId) || null;
      return { userId: data.user_id, status: data.status || 'online', statusText: data.status_text || '' };
    } catch (error: any) {
      warn('user_statuses', error);
      return memory.statuses.get(userId) || null;
    }
  },

  async addReminder(record: ReminderRecord) {
    memory.reminders.set(key(record.userId, record.messageId), record);
    try {
      const { error } = await supabase.from('message_reminders').upsert({
        user_id: record.userId,
        message_id: record.messageId,
        content: record.content,
        sender_name: record.senderName,
        room_id: record.roomId,
        remind_at: record.remindAt,
        delivered: false,
      }, { onConflict: 'user_id,message_id' });
      warn('message_reminders', error);
    } catch (error: any) {
      warn('message_reminders', error);
    }
  },

  async markReminderDelivered(userId: string, messageId: string) {
    memory.reminders.delete(key(userId, messageId));
    try {
      const { error } = await supabase.from('message_reminders')
        .update({ delivered: true })
        .eq('user_id', userId)
        .eq('message_id', messageId);
      warn('message_reminders', error);
    } catch (error: any) {
      warn('message_reminders', error);
    }
  },

  async getPendingReminders(): Promise<ReminderRecord[]> {
    try {
      const { data, error } = await supabase.from('message_reminders')
        .select('*')
        .eq('delivered', false);
      if (error) throw error;
      return (data || []).map((row: any) => ({
        userId: row.user_id,
        messageId: row.message_id,
        content: row.content || '',
        senderName: row.sender_name || '',
        roomId: row.room_id || '',
        remindAt: row.remind_at,
      }));
    } catch (error: any) {
      warn('message_reminders', error);
      return [...memory.reminders.values()];
    }
  },
};
