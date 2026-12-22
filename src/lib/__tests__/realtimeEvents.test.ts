import { describe, it, expect, vi } from 'vitest';
import { handleRealtimeEvent, RealtimeDeps } from '../realtimeEvents';
import { Message } from '../chat';

function createHarness(overrides: Partial<RealtimeDeps> = {}) {
  let messages: Message[] = [];
  let threadReplies: Message[] = [];
  let savedMessages = new Set<string>();
  let typingUsers: string[] = [];
  let roomUnreadCounts: Record<string, number> = {};

  const apply = <T>(get: () => T, set: (value: T) => void) =>
    ((updater: any) => {
      set(typeof updater === 'function' ? updater(get()) : updater);
    }) as any;

  const deps: RealtimeDeps = {
    socket: { send: vi.fn(), readyState: 1 } as any,
    currentUserId: 'u1',
    currentUser: 'User One',
    activeRoomId: 'general',
    threadParentMessage: null,
    userStatus: 'online',
    autoReplyMessage: '',
    typingTimeoutRef: { current: {} },
    setCurrentUserId: vi.fn(),
    setMessages: apply(() => messages, (v) => { messages = v; }),
    setThreadReplies: apply(() => threadReplies, (v) => { threadReplies = v; }),
    setRoomUnreadCounts: apply(() => roomUnreadCounts, (v) => { roomUnreadCounts = v; }),
    setHasMoreMessages: vi.fn(),
    setLoadingMore: vi.fn(),
    setOnlineUsers: vi.fn(),
    setUsers: vi.fn(),
    setRooms: vi.fn(),
    setTypingUsers: apply(() => typingUsers, (v) => { typingUsers = v; }),
    setSavedMessages: apply(() => savedMessages, (v) => { savedMessages = v; }),
    setCurrentReminder: vi.fn(),
    setReadReceipts: vi.fn(),
    setPinnedConversations: vi.fn(),
    setUserStatus: vi.fn(),
    setUserStatusText: vi.fn(),
    onCallEvent: vi.fn(),
    ...overrides,
  };

  return {
    deps,
    get messages() { return messages; },
    get threadReplies() { return threadReplies; },
    get savedMessages() { return savedMessages; },
    get typingUsers() { return typingUsers; },
    get roomUnreadCounts() { return roomUnreadCounts; },
  };
}

const baseMessage = {
  id: 'm1',
  senderId: 'u2',
  senderName: 'User Two',
  content: 'hello',
  timestamp: new Date().toISOString(),
  msgType: 'text',
};

describe('handleRealtimeEvent', () => {
  it('appends incoming messages and flags own messages', () => {
    const h = createHarness();
    handleRealtimeEvent({ type: 'message', ...baseMessage }, h.deps);
    handleRealtimeEvent({ type: 'message', ...baseMessage, id: 'm2', senderId: 'u1' }, h.deps);

    expect(h.messages).toHaveLength(2);
    expect(h.messages[0].isSelf).toBe(false);
    expect(h.messages[1].isSelf).toBe(true);
  });

  it('replaces the list with history', () => {
    const h = createHarness();
    handleRealtimeEvent({ type: 'message', ...baseMessage }, h.deps);
    handleRealtimeEvent({ type: 'message_history', messages: [{ ...baseMessage, id: 'h1', content: 'old' }], hasMore: false }, h.deps);

    expect(h.messages).toHaveLength(1);
    expect(h.messages[0].content).toBe('old');
  });

  it('prepends older messages on load_more', () => {
    const h = createHarness();
    handleRealtimeEvent({ type: 'message', ...baseMessage, id: 'new' }, h.deps);
    handleRealtimeEvent({ type: 'load_more', messages: [{ ...baseMessage, id: 'old' }], hasMore: true }, h.deps);

    expect(h.messages.map((m) => m.id)).toEqual(['old', 'new']);
  });

  it('routes thread replies to the thread panel', () => {
    const h = createHarness({ threadParentMessage: { id: 'parent' } as Message });
    handleRealtimeEvent({ type: 'message', ...baseMessage, threadId: 'parent' }, h.deps);

    expect(h.threadReplies).toHaveLength(1);
    expect(h.messages).toHaveLength(0);
  });

  it('restores saved messages from the server', () => {
    const h = createHarness();
    handleRealtimeEvent({ type: 'saved:messages', messages: [{ messageId: 'm1' }] }, h.deps);
    expect(h.savedMessages.has('m1')).toBe(true);
  });

  it('tracks unread counts for other rooms', () => {
    const h = createHarness();
    handleRealtimeEvent({ type: 'message:unread', roomId: 'random' }, h.deps);
    expect(h.roomUnreadCounts.random).toBe(1);
  });

  it('adds and removes typing users', () => {
    const h = createHarness();
    handleRealtimeEvent({ type: 'typing:start', userId: 'u2' }, h.deps);
    expect(h.typingUsers).toContain('u2');

    handleRealtimeEvent({ type: 'typing:stop', userId: 'u2' }, h.deps);
    expect(h.typingUsers).not.toContain('u2');
  });

  it('delegates call events', () => {
    const h = createHarness();
    handleRealtimeEvent({ type: 'call:incoming', callType: 'audio' }, h.deps);
    expect(h.deps.onCallEvent).toHaveBeenCalledWith(expect.objectContaining({ type: 'call:incoming' }));
  });
});
