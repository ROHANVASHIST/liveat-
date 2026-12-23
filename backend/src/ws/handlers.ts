import { WebSocketServer, WebSocket } from 'ws';
import crypto from 'crypto';
import { supabase, supabaseAuth } from '../lib/supabase';
import { sessionMiddleware } from '../middleware/session';
import { validateClientMessage } from './validate';
import { decryptLegacyContent, migrateLegacyMessages } from '../lib/legacyMessages';
import { clients, broadcastToAll, getOnlineUsers, broadcastUserCount, broadcastOnlineUsers, sendToUser, sendToRoom, notifyUnread } from './hub';
import { callService } from '../services/callService';
import { blockService } from '../services/blockService';
import { sendPushToUser } from '../routes/pushRoutes';
import { realtimeStateService } from '../services/realtimeStateService';

// In-memory stores for realtime-only features (move to a database next).

export function registerWebSocketHandlers(wss: WebSocketServer) {
const WS_RATE_LIMIT = {
  maxMessages: 30,
  windowMs: 60000,
  banThreshold: 5,
};

const wsRateLimitMap = new Map<string, { count: number; windowStart: number; violations: number }>();

wss.on('connection', (ws, req) => {
  const clientId = crypto.randomUUID();
  const clientIP = req.socket.remoteAddress || 'unknown';
  console.log('New WebSocket connection:', clientId, 'from', clientIP);

  // Resolve identity from the session cookie established by /api/auth/session.
  let sessionIdentity: { id: string; name: string } | null = null;
  sessionMiddleware(req as any, {} as any, () => {
    const sessionUser = ((req as any).session)?.user;
    if (sessionUser?.id) {
      sessionIdentity = {
        id: sessionUser.id,
        name: sessionUser.name || sessionUser.email || 'User',
      };
    }
  });

  ws.on('message', async (data) => {
    const now = Date.now();
    let rateRecord = wsRateLimitMap.get(clientIP);
    
    if (!rateRecord || rateRecord.windowStart < now - WS_RATE_LIMIT.windowMs) {
      rateRecord = { count: 0, windowStart: now, violations: 0 };
      wsRateLimitMap.set(clientIP, rateRecord);
    }
    
    rateRecord.count++;
    
    if (rateRecord.count > WS_RATE_LIMIT.maxMessages) {
      rateRecord.violations++;
      if (rateRecord.violations >= WS_RATE_LIMIT.banThreshold) {
        ws.close(1008, 'Rate limit exceeded - connection terminated');
        return;
      }
      ws.send(JSON.stringify({ type: 'error', error: 'Rate limit exceeded. Slow down.' }));
      return;
    }

    const validation = validateClientMessage(data.toString());
    if (!validation.ok) {
      ws.send(JSON.stringify({ type: 'error', error: validation.error }));
      return;
    }
    const message = validation.message;
    
    if (message.type === 'join') {
      let identity: { id: string; name: string; authenticated: boolean } | null = null;

      if (sessionIdentity) {
        identity = { ...(sessionIdentity as { id: string; name: string }), authenticated: true };
      } else if (message.token) {
        const { data: { user: supaUser }, error: tokenError } = await supabaseAuth.auth.getUser(message.token);
        if (tokenError || !supaUser) {
          ws.send(JSON.stringify({ type: 'error', error: 'Invalid or expired token' }));
          return;
        }
        identity = {
          id: supaUser.id,
          name: supaUser.user_metadata?.name || supaUser.email?.split('@')[0] || 'User',
          authenticated: true,
        };
      }

      // Anonymous visitors keep the guest flow, but may only claim a reserved
      // `guest_` identity. Anything else is replaced by the server.
      if (!identity) {
        const requestedId = typeof message.userId === 'string' && message.userId.startsWith('guest_')
          ? message.userId.slice(0, 80)
          : `guest_${crypto.randomUUID()}`;
        identity = {
          id: requestedId,
          name: String(message.userName || 'Guest').slice(0, 40) || 'Guest',
          authenticated: false,
        };
        ws.send(JSON.stringify({
          type: 'identity_assigned',
          userId: identity.id,
          userName: identity.name,
        }));
      }

      const joinedRoomId = message.roomId || 'general';
      clients.set(clientId, { 
        id: identity.id, 
        name: identity.name, 
        ws,
        authenticated: identity.authenticated,
        roomId: joinedRoomId,
        joinedAt: new Date(),
        messageCount: 0,
        lastMessageTime: now,
      });
      console.log(`Client ${identity.id} joined as ${identity.name} on connection ${clientId}`);
      
      try {
        await supabase
          .from('security_audit_log')
          .insert({
            user_id: identity.id,
            event_type: 'WEBSOCKET_CONNECT',
            success: true,
            ip_address: clientIP,
          });
      } catch (e) {
        // table might not exist
      }
      
      broadcastUserCount();

      ws.send(JSON.stringify({
        type: 'online_users',
        users: getOnlineUsers(),
      }));
      
      broadcastToAll({
        type: 'user_joined',
        userId: identity.id,
        userName: identity.name,
        timestamp: new Date().toISOString(),
      });

      broadcastOnlineUsers();

      // Acknowledge the join so the client can safely request state afterwards.
      ws.send(JSON.stringify({ type: 'joined', roomId: joinedRoomId }));
    } else if (message.type === 'message') {
      const client = clients.get(clientId);
      if (!client) {
        ws.send(JSON.stringify({ type: 'error', error: 'Join a room first' }));
        return;
      }
      client.messageCount++;
      client.lastMessageTime = now;

      if (!message.roomId) {
        ws.send(JSON.stringify({ type: 'error', error: 'roomId is required' }));
        return;
      }
      if (typeof message.content === 'string' && message.content.length > 20000) {
        ws.send(JSON.stringify({ type: 'error', error: 'Message too long' }));
        return;
      }

      // Identity always comes from the joined connection, never from the payload.
      const senderId = client.id;
      const senderName = client.name;

      // Hide the message from anyone with a block relationship (either direction).
      const relationships = await blockService.getUserBlockingRelationships(senderId);
      const hiddenUserIds = new Set([...relationships.blocked, ...relationships.blockedBy]);
      
      let mediaUrl = message.mediaUrl;
      let mediaStoragePath: string | null = null;

      if (mediaUrl && mediaUrl.startsWith('data:')) {
        try {
          const contentTypeMatch = mediaUrl.match(/^data:([^;]+);base64,/);
          const contentType = contentTypeMatch ? contentTypeMatch[1] : 'application/octet-stream';
          const base64Clean = mediaUrl.replace(/^data:[^;]+;base64,/, '');
          const buffer = Buffer.from(base64Clean, 'base64');

          const ext = contentType.split('/')[1]?.split(';')[0] || 'bin';
          const fileName = `${Date.now()}-${Math.random().toString(36).slice(2)}.${ext}`;
          const filePath = `uploads/${fileName}`;

          const { error: uploadError } = await supabase.storage
            .from('chat-media')
            .upload(filePath, buffer, {
              contentType,
              upsert: false,
            });

          if (!uploadError) {
            const { data: urlData } = supabase.storage
              .from('chat-media')
              .getPublicUrl(filePath);
            mediaUrl = urlData.publicUrl;
            mediaStoragePath = filePath;
            console.log('Media uploaded to storage:', filePath);
          } else {
            console.error('Failed to upload media:', uploadError);
          }
        } catch (err) {
          console.error('Error uploading inline media:', err);
        }
      }

      const expiresAt = new Date();
      expiresAt.setDate(expiresAt.getDate() + 7);

      const replyTo = message.replyTo ? {
        id: message.replyTo.id,
        content: message.replyTo.content,
        senderName: message.replyTo.senderName,
        type: message.replyTo.type,
      } : null;

      let savedMessage: any = null;
      try {
        const insertData: any = {
          sender_id: senderId,
          sender_name: senderName,
          content: message.content,
          room_id: message.roomId,
          message_type: message.msgType || 'text',
          media_url: mediaUrl,
          media_storage_path: mediaStoragePath,
          expires_at: expiresAt.toISOString(),
        };
        if (replyTo) {
          insertData.reply_to_msg_id = replyTo.id;
        }
        if (message.threadId) {
          insertData.thread_id = message.threadId;
        }

        let { data: msg, error: insertError } = await supabase
          .from('messages')
          .insert(insertData)
          .select()
          .single();

        if (insertError && message.threadId) {
          // thread_id column not migrated yet: never drop the message.
          delete insertData.thread_id;
          ({ data: msg, error: insertError } = await supabase
            .from('messages')
            .insert(insertData)
            .select()
            .single());
        }

        savedMessage = msg;
      } catch (e) {
        // messages table might not exist
      }

      const msgType = message.msgType || 'text';
      sendToRoom(message.roomId, {
        type: 'message',
        id: savedMessage?.id || Date.now().toString(),
        senderId: senderId,
        senderName: senderName,
        content: message.content,
        timestamp: savedMessage?.created_at || new Date().toISOString(),
        expiresAt: savedMessage?.expires_at || expiresAt.toISOString(),
        msgType: msgType,
        mediaUrl: mediaUrl,
        replyTo: replyTo,
        threadId: message.threadId,
        isForwarded: message.isForwarded || false,
      }, hiddenUserIds);
      notifyUnread(message.roomId, senderId, senderName, hiddenUserIds);

      // Direct messages also notify the recipient's devices if they're offline.
      if (message.targetId && ![...clients.values()].some((c) => c.id === message.targetId)) {
        sendPushToUser(message.targetId, {
          title: senderName,
          body: (message.content || 'New message').slice(0, 140),
          url: '/',
        }).catch(() => {});
      }
    } else if (message.type === 'read_receipt') {
      const client = clients.get(clientId);
      if (!client) return;
      sendToRoom(client.roomId, {
        type: 'read_receipt',
        messageId: message.messageId,
        userId: client.id,
        timestamp: new Date().toISOString(),
      });
    } else if (message.type === 'typing') {
      broadcastToAll({
        type: 'typing',
        userId: message.userId,
        roomId: message.roomId,
        isTyping: message.isTyping,
      });
    } else if (message.type === 'create_room') {
      let room: any = null;
      try {
        const { data: r } = await supabase
          .from('rooms')
          .insert({
            name: message.roomName,
            description: message.roomDescription,
            type: message.roomType || 'public',
          })
          .select()
          .single();
        room = r;
      } catch (e) {
        // rooms table might not exist
      }

      broadcastToAll({
        type: 'room_created',
        roomId: room?.id || Date.now().toString(),
        roomName: message.roomName,
        roomDescription: message.roomDescription,
        roomType: message.roomType || 'public',
      });
    } else if (message.type === 'load_messages') {
      const client = clients.get(clientId);
      if (!client) return;
      const roomId = client.roomId;
      let messages: any[] = [];
      try {
        const sevenDaysAgo = new Date();
        sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 7);

        const { data: msgs } = await supabase
          .from('messages')
          .select('*')
          .eq('room_id', roomId)
          .gte('created_at', sevenDaysAgo.toISOString())
          .order('created_at', { ascending: true })
          .limit(200);
        if (msgs) messages = msgs;
      } catch (e) {
        // messages table might not exist
      }
      // Thread replies belong to the thread panel, not the main room.
      messages = messages.filter((m) => !m.thread_id);

      const relationships = await blockService.getUserBlockingRelationships(client.id);
      const hiddenUserIds = new Set([...relationships.blocked, ...relationships.blockedBy]);
      messages = messages.filter((m) => !hiddenUserIds.has(m.sender_id));

      migrateLegacyMessages(messages);
      ws.send(JSON.stringify({
        type: 'message_history',
        messages: messages.map((msg: any) => ({
          id: msg.id,
          senderId: msg.sender_id,
          senderName: msg.sender_name,
          content: decryptLegacyContent(msg.content),
          timestamp: msg.created_at,
          expiresAt: msg.expires_at,
          msgType: msg.message_type,
          mediaUrl: msg.media_url,
          replyTo: msg.reply_to_msg_id ? {
            id: msg.reply_to_msg_id,
          } : null,
        })),
        hasMore: messages.length >= 200,
      }));
    } else if (message.type === 'load_more') {
      const client = clients.get(clientId);
      if (!client) return;
      // Keyset pagination: fetch the page of messages older than `before`.
      const limit = Math.min(Math.max(parseInt(message.limit, 10) || 50, 1), 100);
      let older: any[] = [];
      let hasMore = false;
      try {
        let query = supabase
          .from('messages')
          .select('*')
          .eq('room_id', client.roomId)
          .order('created_at', { ascending: false })
          .limit(limit + 1);
        if (message.before) {
          query = query.lt('created_at', message.before);
        }
        const { data: rows } = await query;
        if (rows) {
          hasMore = rows.length > limit;
          older = rows.slice(0, limit).reverse();
        }
      } catch (e) {
        // messages table might not exist
      }
      older = older.filter((m) => !m.thread_id);

      const relationships = await blockService.getUserBlockingRelationships(client.id);
      const hiddenUserIds = new Set([...relationships.blocked, ...relationships.blockedBy]);
      older = older.filter((m) => !hiddenUserIds.has(m.sender_id));

      migrateLegacyMessages(older);
      ws.send(JSON.stringify({
        type: 'load_more',
        messages: older.map((msg: any) => ({
          id: msg.id,
          senderId: msg.sender_id,
          senderName: msg.sender_name,
          content: decryptLegacyContent(msg.content),
          timestamp: msg.created_at,
          expiresAt: msg.expires_at,
          msgType: msg.message_type,
          mediaUrl: msg.media_url,
          replyTo: msg.reply_to_msg_id ? {
            id: msg.reply_to_msg_id,
          } : null,
        })),
        hasMore,
      }));
    } else if (message.type === 'load_status') {
      let status: any[] = [];
      try {
        const { data: s } = await supabase
          .from('status_updates')
          .select('*')
          .gte('expires_at', new Date().toISOString())
          .order('created_at', { ascending: false });
        if (s) status = s;
      } catch (e) {
        // status_updates table might not exist
      }

      ws.send(JSON.stringify({
        type: 'status_updates',
        status: status,
      }));
    } else if (message.type === 'reaction') {
      const client = clients.get(clientId);
      if (!client) return;
      sendToRoom(client.roomId, {
        type: 'reaction',
        messageId: message.messageId,
        emoji: message.emoji,
        userId: client.id,
        timestamp: new Date().toISOString(),
      });
    } else if (message.type === 'typing:start') {
      const client = clients.get(clientId);
      if (client) {
        const roomId = message.roomId || '';
        const targetId = message.targetId || '';
        if (targetId) {
          sendToUser(targetId, {
            type: 'typing:start',
            userId: client.id,
            userName: client.name,
            roomId,
          });
        } else if (roomId) {
          clients.forEach((c) => {
            if (c.id !== client.id && c.ws && c.ws.readyState === WebSocket.OPEN) {
              c.ws.send(JSON.stringify({
                type: 'typing:start',
                userId: client.id,
                userName: client.name,
                roomId,
              }));
            }
          });
        }
      }
    } else if (message.type === 'typing:stop') {
      const client = clients.get(clientId);
      if (client) {
        const roomId = message.roomId || '';
        const targetId = message.targetId || '';
        if (targetId) {
          sendToUser(targetId, {
            type: 'typing:stop',
            userId: client.id,
            roomId,
          });
        } else if (roomId) {
          clients.forEach((c) => {
            if (c.id !== client.id && c.ws && c.ws.readyState === WebSocket.OPEN) {
              c.ws.send(JSON.stringify({
                type: 'typing:stop',
                userId: client.id,
                roomId,
              }));
            }
          });
        }
      }
    } else if (message.type === 'user:status') {
      const client = clients.get(clientId);
      if (client) {
        await realtimeStateService.setStatus(client.id, message.status, message.statusText || '');
        broadcastToAll({
          type: 'user:status',
          userId: client.id,
          userName: client.name,
          status: message.status,
          statusText: message.statusText || '',
        });
      }
    } else if (message.type === 'conversation:pin') {
      const client = clients.get(clientId);
      if (client) {
        await realtimeStateService.pinConversation({
          userId: client.id,
          conversationId: message.conversationId,
          conversationName: message.conversationName,
        });
      }
    } else if (message.type === 'conversation:unpin') {
      const client = clients.get(clientId);
      if (client) {
        await realtimeStateService.unpinConversation(client.id, message.conversationId);
      }
    } else if (message.type === 'message:save') {
      const client = clients.get(clientId);
      if (client) {
        await realtimeStateService.saveMessage({
          userId: client.id,
          messageId: message.messageId,
          content: message.content,
          senderName: message.senderName,
          roomId: message.roomId,
        });
        ws.send(JSON.stringify({ type: 'message:saved', messageId: message.messageId }));
      }
    } else if (message.type === 'message:unsave') {
      const client = clients.get(clientId);
      if (client) {
        await realtimeStateService.unsaveMessage(client.id, message.messageId);
        ws.send(JSON.stringify({ type: 'message:unsaved', messageId: message.messageId }));
      }
    } else if (message.type === 'message:remind') {
      const client = clients.get(clientId);
      if (client) {
        const remindAt = new Date(Date.now() + (message.minutes || 5) * 60 * 1000);
        await realtimeStateService.addReminder({
          userId: client.id,
          messageId: message.messageId,
          content: message.content,
          senderName: message.senderName,
          roomId: message.roomId,
          remindAt: remindAt.toISOString(),
        });
        setTimeout(() => {
          sendToUser(client!.id, {
            type: 'message:reminder',
            messageId: message.messageId,
            content: message.content,
            senderName: message.senderName,
            roomId: message.roomId,
          });
          realtimeStateService.markReminderDelivered(client!.id, message.messageId);
        }, message.minutes * 60 * 1000);
        ws.send(JSON.stringify({ type: 'message:reminder_set', messageId: message.messageId, minutes: message.minutes }));
      }
    } else if (message.type === 'init:saved') {
      const client = clients.get(clientId);
      if (client) {
        const userSaved = await realtimeStateService.getSaved(client.id);
        ws.send(JSON.stringify({ type: 'saved:messages', messages: userSaved }));
      }
    } else if (message.type === 'init:pinned') {
      const client = clients.get(clientId);
      if (client) {
        const userPinned = await realtimeStateService.getPinned(client.id);
        ws.send(JSON.stringify({ type: 'pinned:conversations', conversations: userPinned }));
      }
    } else if (message.type === 'init:status') {
      const client = clients.get(clientId);
      if (client) {
        const userStatus = await realtimeStateService.getStatus(client.id);
        ws.send(JSON.stringify({
          type: 'user:current_status',
          status: userStatus?.status || 'online',
          statusText: userStatus?.statusText || '',
        }));
      }
    } else if (message.type === 'call:initiate') {
      const client = clients.get(clientId);
      if (!client || !client.authenticated) {
        ws.send(JSON.stringify({ type: 'error', error: 'Authentication required' }));
        return;
      }
      const existing = callService.getPendingCall(message.calleeId);
      if (existing && existing.status === 'ringing') {
        ws.send(JSON.stringify({
          type: 'call:initiated',
          callId: existing.id,
          calleeId: message.calleeId,
          delivered: true,
        }));
        return;
      }
      const call = callService.initiateCall(
        message.callerId,
        message.calleeId,
        message.callerName,
        message.callType
      );
      const sent = sendToUser(message.calleeId, {
        type: 'call:incoming',
        callId: call.id,
        callerId: message.callerId,
        callerName: message.callerName,
        callerAvatar: message.callerAvatar,
        callType: message.callType,
      });
      ws.send(JSON.stringify({
        type: 'call:initiated',
        callId: call.id,
        calleeId: message.calleeId,
        delivered: sent,
      }));
    } else if (message.type === 'call:offer') {
      let callId = message.callId;
      if (callId === 'pending' || !callId) {
        const client = clients.get(clientId);
        if (client) {
          const call = callService.initiateCall(
            message.callerId,
            message.targetId,
            message.callerName || client.name,
            message.callType || 'audio'
          );
          callId = call.id;
          ws.send(JSON.stringify({
            type: 'call:initiated',
            callId: call.id,
            calleeId: message.targetId,
            delivered: true,
          }));
          sendToUser(message.targetId, {
            type: 'call:incoming',
            callId: call.id,
            callerId: message.callerId,
            callerName: message.callerName || client.name,
            callType: message.callType || 'audio',
            channelName: message.channelName,
          });
        }
      }
      sendToUser(message.targetId, {
        type: message.type,
        callId,
        userId: message.userId,
        callerId: message.callerId,
        data: message.data,
        callType: message.callType,
      });
    } else if (message.type === 'call:answer' || message.type === 'call:ice-candidate') {
      sendToUser(message.targetId, {
        type: message.type,
        callId: message.callId,
        userId: message.userId,
        data: message.data,
      });
    } else if (message.type === 'call:accept') {
      const call = callService.acceptCall(message.callId);
      if (call) {
        sendToUser(call.callerId, {
          type: 'call:accepted',
          callId: call.id,
          calleeId: message.userId,
        });
        ws.send(JSON.stringify({ type: 'call:accepted', callId: call.id }));
      }
    } else if (message.type === 'call:reject') {
      const call = callService.rejectCall(message.callId);
      if (call) {
        sendToUser(call.callerId, {
          type: 'call:rejected',
          callId: call.id,
          calleeId: message.userId,
        });
      }
    } else if (message.type === 'call:end') {
      const call = callService.endCall(message.callId);
      if (call) {
        const otherId = call.callerId === message.userId ? call.calleeId : call.callerId;
        sendToUser(otherId, {
          type: 'call:ended',
          callId: call.id,
          userId: message.userId,
        });
      }
    }
  });

  ws.on('close', () => {
    const client = clients.get(clientId);
    if (client) {
      console.log(`Client ${clientId} disconnected (${client.name})`);
      clients.delete(clientId);
      const stillConnected = [...clients.values()].some(c => c.id === client.id);
      if (!stillConnected) {
        broadcastUserCount();
        broadcastToAll({
          type: 'user_left',
          userId: client.id,
          timestamp: new Date().toISOString(),
        });
      }
      broadcastOnlineUsers();
    }
  });

  ws.on('error', (error) => {
    console.error('WebSocket error:', error);
  });
});

  // Reschedule persisted reminders after a restart.
  (async () => {
    const pending = await realtimeStateService.getPendingReminders();
    for (const reminder of pending) {
      const delay = new Date(reminder.remindAt).getTime() - Date.now();
      if (delay <= 0) continue;
      setTimeout(() => {
        sendToUser(reminder.userId, {
          type: 'message:reminder',
          messageId: reminder.messageId,
          content: reminder.content,
          senderName: reminder.senderName,
          roomId: reminder.roomId,
        });
        realtimeStateService.markReminderDelivered(reminder.userId, reminder.messageId);
      }, delay);
    }
  })();
}
