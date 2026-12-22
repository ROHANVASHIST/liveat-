import { useState } from 'react';
import { Message } from './chat';
import { API_BASE_URL } from './api';

interface UseThreadsOptions {
  ws: WebSocket | null;
  currentUserId: string;
  currentUser: string;
  activeRoomId: string;
}

/**
 * Thread panel state: the parent message, its replies and the send action.
 */
export function useThreads({ ws, currentUserId, currentUser, activeRoomId }: UseThreadsOptions) {
  const [threadParentMessage, setThreadParentMessage] = useState<Message | null>(null);
  const [threadReplies, setThreadReplies] = useState<Message[]>([]);
  const [isThreadOpen, setIsThreadOpen] = useState(false);

  const openThread = async (message: Message) => {
    setThreadParentMessage(message);
    setThreadReplies([]);
    setIsThreadOpen(true);
    try {
      const res = await fetch(`${API_BASE_URL}/api/messages/${message.id}/replies`, { credentials: 'include' });
      if (!res.ok) return;
      const rows = await res.json();
      setThreadReplies((rows || []).map((msg: any) => ({
        id: msg.id,
        senderId: msg.senderId,
        senderName: msg.senderName,
        content: msg.content,
        timestamp: new Date(msg.timestamp),
        isSelf: msg.senderId === currentUserId,
        type: (msg.msgType || 'text') as 'text' | 'image' | 'file',
        mediaUrl: msg.mediaUrl,
      })));
    } catch {}
  };

  const closeThread = () => {
    setThreadParentMessage(null);
    setThreadReplies([]);
    setIsThreadOpen(false);
  };

  const sendThreadMessage = (content: string) => {
    if (!ws || !threadParentMessage || !content.trim()) return;
    const threadId = threadParentMessage.id;
    ws.send(JSON.stringify({
      type: 'message',
      content,
      senderId: currentUserId,
      senderName: currentUser,
      roomId: activeRoomId,
      msgType: 'text',
      threadId,
    }));
  };

  return {
    threadParentMessage,
    threadReplies,
    setThreadReplies,
    isThreadOpen,
    openThread,
    closeThread,
    sendThreadMessage,
  };
}
