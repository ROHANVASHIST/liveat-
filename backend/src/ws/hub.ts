import { WebSocket } from 'ws';

export interface Client {
  id: string;
  name: string;
  ws: WebSocket;
  authenticated: boolean;
  roomId: string;
  joinedAt: Date;
  messageCount: number;
  lastMessageTime: number;
}

export const clients: Map<string, Client> = new Map();

interface HubServer {
  clients: Set<WebSocket>;
}

let hubServer: HubServer | null = null;

/** Must be called once the WebSocketServer exists. */
export function setHubServer(server: HubServer) {
  hubServer = server;
}

export function broadcastToAll(data: object) {
  if (!hubServer) return;
  const message = JSON.stringify(data);
  hubServer.clients.forEach((client) => {
    if (client.readyState === WebSocket.OPEN) {
      client.send(message);
    }
  });
}

export function getOnlineUsers(): { id: string; name: string }[] {
  const seen = new Map<string, string>();
  clients.forEach((c) => {
    if (!seen.has(c.id)) {
      seen.set(c.id, c.name);
    }
  });
  return Array.from(seen.entries()).map(([id, name]) => ({ id, name }));
}

export function broadcastUserCount() {
  broadcastToAll({
    type: 'user_count',
    count: getOnlineUsers().length,
  });
}

export function broadcastOnlineUsers() {
  broadcastToAll({
    type: 'online_users',
    users: getOnlineUsers(),
  });
}

export function sendToUser(userId: string, data: object): boolean {
  const message = JSON.stringify(data);
  let sent = false;
  clients.forEach((c) => {
    if (c.id === userId && c.ws && c.ws.readyState === WebSocket.OPEN) {
      try {
        c.ws.send(message);
        sent = true;
      } catch (e) {
        console.error(`Failed to send to user ${userId}:`, e);
      }
    }
  });
  return sent;
}

/** Deliver a payload to every connection currently joined to a room. */
export function sendToRoom(roomId: string, data: object, excludeUserIds?: Set<string>) {
  const message = JSON.stringify(data);
  clients.forEach((c) => {
    if (c.roomId === roomId && c.ws.readyState === WebSocket.OPEN && !excludeUserIds?.has(c.id)) {
      c.ws.send(message);
    }
  });
}

/** Tell connections outside a room that there is new activity, without content. */
export function notifyUnread(roomId: string, senderId: string, senderName: string, excludeUserIds?: Set<string>) {
  const message = JSON.stringify({
    type: 'message:unread',
    roomId,
    senderId,
    senderName,
    timestamp: new Date().toISOString(),
  });
  clients.forEach((c) => {
    if (
      c.roomId !== roomId &&
      c.id !== senderId &&
      c.ws.readyState === WebSocket.OPEN &&
      !excludeUserIds?.has(c.id)
    ) {
      c.ws.send(message);
    }
  });
}
