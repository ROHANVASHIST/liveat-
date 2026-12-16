import { useState } from 'react';
import { Message } from './chat';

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

  const openThread = (message: Message) => {
    setThreadParentMessage(message);
    setThreadReplies([]);
    setIsThreadOpen(true);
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
    setThreadReplies((prev) => [...prev, {
      id: Date.now().toString(),
      senderId: currentUserId,
      senderName: currentUser,
      content,
      timestamp: new Date(),
      isSelf: true,
      type: 'text',
    }]);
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
