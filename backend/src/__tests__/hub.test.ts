import { WebSocket } from 'ws';
import { clients, sendToRoom, notifyUnread } from '../ws/hub';

function fakeClient(id: string, roomId: string) {
  const sent: string[] = [];
  const ws: any = {
    readyState: WebSocket.OPEN,
    send: (message: string) => sent.push(message),
  };
  clients.set(id, {
    id,
    name: id,
    ws,
    authenticated: true,
    roomId,
    joinedAt: new Date(),
    messageCount: 0,
    lastMessageTime: 0,
  });
  return sent;
}

describe('hub delivery', () => {
  afterEach(() => clients.clear());

  it('sends room messages only to connections in that room', () => {
    const inRoom = fakeClient('a', 'general');
    const otherRoom = fakeClient('b', 'random');

    sendToRoom('general', { type: 'message', content: 'x' });

    expect(inRoom).toHaveLength(1);
    expect(otherRoom).toHaveLength(0);
  });

  it('excludes blocked users from room delivery', () => {
    const allowed = fakeClient('a', 'general');
    const blocked = fakeClient('b', 'general');

    sendToRoom('general', { type: 'message' }, new Set(['b']));

    expect(allowed).toHaveLength(1);
    expect(blocked).toHaveLength(0);
  });

  it('excludes blocked users from unread notifications', () => {
    const allowed = fakeClient('a', 'another-room');
    const blocked = fakeClient('b', 'another-room');

    notifyUnread('general', 'sender-id', 'Sender', new Set(['b']));

    expect(allowed).toHaveLength(1);
    expect(blocked).toHaveLength(0);
  });
});
