import { Dispatch, MutableRefObject, SetStateAction } from 'react';
import { ChatRoom, ChatUser, Message } from './chat';

export interface RealtimeDeps {
  socket: WebSocket;
  currentUserId: string;
  currentUser: string;
  activeRoomId: string;
  threadParentMessage: Message | null;
  userStatus: string;
  autoReplyMessage: string;
  typingTimeoutRef: MutableRefObject<Record<string, ReturnType<typeof setTimeout>>>;
  setCurrentUserId: Dispatch<SetStateAction<string>>;
  setMessages: Dispatch<SetStateAction<Message[]>>;
  setThreadReplies: Dispatch<SetStateAction<Message[]>>;
  setRoomUnreadCounts: Dispatch<SetStateAction<Record<string, number>>>;
  setHasMoreMessages: Dispatch<SetStateAction<boolean>>;
  setLoadingMore: Dispatch<SetStateAction<boolean>>;
  setOnlineUsers: Dispatch<SetStateAction<number>>;
  setUsers: Dispatch<SetStateAction<ChatUser[]>>;
  setRooms: Dispatch<SetStateAction<ChatRoom[]>>;
  setTypingUsers: Dispatch<SetStateAction<string[]>>;
  setSavedMessages: Dispatch<SetStateAction<Set<string>>>;
  setCurrentReminder: Dispatch<SetStateAction<{ messageId: string; content: string; senderName: string; roomId: string } | null>>;
  setReadReceipts: Dispatch<SetStateAction<Record<string, string[]>>>;
  setPinnedConversations: Dispatch<SetStateAction<Set<string>>>;
  setUserStatus: Dispatch<SetStateAction<string>>;
  setUserStatusText: Dispatch<SetStateAction<string>>;
  onCallEvent: (data: any) => void;
}

export function handleRealtimeEvent(data: any, deps: RealtimeDeps) {
      switch (data.type) {
        case 'identity_assigned':
          // The server owns the identity of anonymous visitors.
          deps.setCurrentUserId(prev => prev || data.userId);
          break;
        case 'joined':
          // The connection is registered server-side; now it is safe to request state.
          deps.socket.send(JSON.stringify({ type: 'load_messages', roomId: data.roomId || deps.activeRoomId }));
          deps.socket.send(JSON.stringify({ type: 'load_status' }));
          deps.socket.send(JSON.stringify({ type: 'init:saved' }));
          deps.socket.send(JSON.stringify({ type: 'init:pinned' }));
          deps.socket.send(JSON.stringify({ type: 'init:status' }));
          break;
        case 'message:unread':
          deps.setRoomUnreadCounts(prev => ({
            ...prev,
            [data.roomId || 'unknown']: (prev[data.roomId || 'unknown'] || 0) + 1,
          }));
          break;
        case 'message': {
          const isThreadMsg = data.threadId;
          if (isThreadMsg && deps.threadParentMessage) {
            deps.setThreadReplies(prev => [...prev, {
              id: data.id,
              senderId: data.senderId,
              senderName: data.senderName,
              content: data.content,
              timestamp: new Date(data.timestamp),
              isSelf: data.senderId === (deps.currentUserId || deps.currentUser),
              type: 'text',
            }]);
            break;
          }
          deps.setMessages((prev) => [...prev, {
            id: data.id,
            senderId: data.senderId,
            senderName: data.senderName,
            content: data.content,
            timestamp: new Date(data.timestamp),
            isSelf: data.senderId === (deps.currentUserId || deps.currentUser),
            type: data.msgType as 'text' | 'image' | 'file',
            mediaUrl: data.mediaUrl,
            replyTo: data.replyTo,
            isForwarded: data.isForwarded,
          }]);
          // Track unread counts for non-self messages in non-active rooms
          if (data.senderId !== (deps.currentUserId || deps.currentUser) && data.roomId !== deps.activeRoomId) {
            deps.setRoomUnreadCounts(prev => ({
              ...prev,
              [data.roomId || 'unknown']: (prev[data.roomId || 'unknown'] || 0) + 1,
            }));
          }
          // Auto-reply when away
          if (data.senderId !== (deps.currentUserId || deps.currentUser) && deps.userStatus === 'away' && deps.autoReplyMessage && deps.socket.readyState === WebSocket.OPEN) {
            setTimeout(() => {
              deps.socket.send(JSON.stringify({
                type: 'message',
                content: deps.autoReplyMessage,
                senderId: deps.currentUserId || deps.currentUser,
                senderName: deps.currentUser,
                roomId: data.roomId || deps.activeRoomId,
                msgType: 'text',
              }));
            }, 2000);
          }
          break;
        }
        case 'message_history':
          deps.setMessages(data.messages.map((msg: any) => ({
            id: msg.id,
            senderId: msg.senderId,
            senderName: msg.senderName,
            content: msg.content,
            timestamp: new Date(msg.timestamp),
            isSelf: msg.senderId === (deps.currentUserId || deps.currentUser),
            type: msg.msgType as 'text' | 'image' | 'file',
            mediaUrl: msg.mediaUrl,
            replyTo: msg.replyTo,
          })));
          deps.setHasMoreMessages(data.hasMore !== false);
          deps.setLoadingMore(false);
          break;
        case 'load_more':
          deps.setMessages(prev => [
            ...(data.messages || []).map((msg: any) => ({
              id: msg.id,
              senderId: msg.senderId,
              senderName: msg.senderName,
              content: msg.content,
              timestamp: new Date(msg.timestamp),
              isSelf: msg.senderId === (deps.currentUserId || deps.currentUser),
              type: msg.msgType as 'text' | 'image' | 'file',
              mediaUrl: msg.mediaUrl,
              replyTo: msg.replyTo,
            })),
            ...prev,
          ]);
          deps.setHasMoreMessages(data.hasMore !== false);
          deps.setLoadingMore(false);
          break;
        case 'user_count':
          deps.setOnlineUsers(data.count);
          break;
        case 'online_users':
          deps.setUsers((prev) => {
            const onlineIds = new Set(data.users.map((u: any) => u.id));
            return prev.map(u => ({
              ...u,
              status: u.id === 'ai-concierge-node' ? 'online' as const : (onlineIds.has(u.id) ? 'online' as const : 'offline' as const),
            }));
          });
          break;
        case 'user_joined':
          deps.setUsers((prev) => {
            const filtered = prev.filter(u => u.id !== data.userId && u.id !== 'ai-concierge-node');
            return [{
               id: 'ai-concierge-node',
                name: 'Concierge Core',
                avatar: 'https://cdn-icons-png.flaticon.com/512/8649/8649307.png',
               status: 'online'
            }, ...filtered, {
              id: data.userId,
              name: data.userName,
              status: 'online',
            }];
          });
          break;
        case 'user_left':
          deps.setUsers((prev) => prev.map(u => u.id === data.userId ? { ...u, status: 'offline' as const } : u));
          break;
        case 'room_created':
          deps.setRooms((prev) => [
            ...prev,
            {
              id: data.roomId,
              name: data.roomName,
              description: data.roomDescription,
              onlineUsers: 0,
              type: data.roomType,
            },
          ]);
          break;
        case 'reaction':
          deps.setMessages((prev) => prev.map(m => {
            if (m.id === data.messageId) {
               const existing = m.reactions || [];
               return { 
                 ...m, 
                 reactions: [...existing.filter(r => r.userId !== data.userId || r.emoji !== data.emoji), { emoji: data.emoji, userId: data.userId }] 
               };
            }
            return m;
          }));
          break;
        case 'call:incoming':
        case 'call:initiated':
        case 'call:accepted':
        case 'call:rejected':
        case 'call:ended':
          deps.onCallEvent(data);
          break;
        case 'typing:start':
          if (data.userId !== (deps.currentUserId || deps.currentUser)) {
            deps.setTypingUsers(prev => prev.includes(data.userId) ? prev : [...prev, data.userId]);
            if (deps.typingTimeoutRef.current[data.userId]) {
              clearTimeout(deps.typingTimeoutRef.current[data.userId]);
            }
            deps.typingTimeoutRef.current[data.userId] = setTimeout(() => {
              deps.setTypingUsers(prev => prev.filter(id => id !== data.userId));
            }, 3000);
          }
          break;
        case 'typing:stop':
          deps.setTypingUsers(prev => prev.filter(id => id !== data.userId));
          if (deps.typingTimeoutRef.current[data.userId]) {
            clearTimeout(deps.typingTimeoutRef.current[data.userId]);
          }
          break;
        case 'user:status':
          deps.setUsers(prev => prev.map(u =>
            u.id === data.userId ? { ...u, status: data.status as any } : u
          ));
          break;
        case 'message:saved':
          deps.setSavedMessages(prev => new Set(prev).add(data.messageId));
          break;
        case 'saved:messages':
          deps.setSavedMessages(new Set((data.messages || []).map((m: any) => m.messageId)));
          break;
        case 'message:unsaved':
          deps.setSavedMessages(prev => { const next = new Set(prev); next.delete(data.messageId); return next; });
          break;
        case 'message:reminder':
          deps.setCurrentReminder({ messageId: data.messageId, content: data.content, senderName: data.senderName, roomId: data.roomId });
          break;
        case 'read_receipt':
          deps.setReadReceipts(prev => ({
            ...prev,
            [data.messageId]: [...new Set([...(prev[data.messageId] || []), data.userId])],
          }));
          break;
        case 'pinned:conversations':
          deps.setPinnedConversations(new Set((data.conversations || []).map((c: any) => c.conversationId)));
          break;
        case 'user:current_status':
          if (data.status) deps.setUserStatus(data.status);
          if (data.statusText !== undefined) deps.setUserStatusText(data.statusText);
          break;
      }
}
