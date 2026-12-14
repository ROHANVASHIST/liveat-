// Shared chat types and pure helpers used by App and its feature components.

export interface Message {
  id: string;
  senderId: string;
  senderName: string;
  senderAvatar?: string;
  content: string;
  timestamp: Date;
  isSelf?: boolean;
  type?: 'text' | 'image' | 'file';
  mediaUrl?: string;
  status?: 'sent' | 'delivered' | 'read';
  isPinned?: boolean;
  reactions?: { emoji: string; userId: string; userName?: string }[];
  isEdited?: boolean;
  isForwarded?: boolean;
  replyTo?: { id: string; content: string; senderName: string; type?: string };
  caption?: string;
}

export interface ChatUser {
  id: string;
  name: string;
  avatar?: string;
  status: 'online' | 'offline' | 'away';
  lastMessage?: string;
  lastMessageTime?: Date;
  email?: string;
}

export interface ChatRoom {
  id: string;
  name: string;
  description: string;
  onlineUsers: number;
  lastMessage?: string;
  type: 'public' | 'private' | 'direct';
}

export type QueuedMessage = {
  content: string;
  senderId: string;
  senderName: string;
  roomId: string;
  msgType: string;
  mediaUrl?: string;
  replyTo?: any;
  threadId?: string;
};

export const MESSAGE_QUEUE_KEY = 'message-queue';

export function loadQueuedMessages(): QueuedMessage[] {
  try {
    return JSON.parse(localStorage.getItem(MESSAGE_QUEUE_KEY) || '[]');
  } catch {
    return [];
  }
}

export function urlBase64ToUint8Array(base64String: string) {
  const padding = '='.repeat((4 - base64String.length % 4) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const output = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; ++i) {
    output[i] = rawData.charCodeAt(i);
  }
  return output;
}

/** Deterministic room id for a direct conversation between two users. */
export function getDMRoomId(uid1: string, uid2: string): string {
  const sorted = [uid1, uid2].sort();
  return `dm_${sorted[0]}_${sorted[1]}`;
}
