import { z } from 'zod';

// Types the WebSocket server knows how to handle.
const KNOWN_TYPES = new Set([
  'join',
  'message',
  'read_receipt',
  'typing',
  'create_room',
  'load_messages',
  'load_more',
  'load_status',
  'reaction',
  'typing:start',
  'typing:stop',
  'user:status',
  'conversation:pin',
  'conversation:unpin',
  'message:save',
  'message:unsave',
  'message:remind',
  'init:saved',
  'init:pinned',
  'init:status',
  'call:initiate',
  'call:offer',
  'call:answer',
  'call:ice-candidate',
  'call:accept',
  'call:reject',
  'call:end',
  'admin:delete_user',
  'admin:delete_room',
  'admin:broadcast',
]);

const MAX_RAW_LENGTH = 200_000;

const replyToSchema = z.object({
  id: z.string().max(200),
  content: z.string().max(20_000),
  senderName: z.string().max(200).optional(),
  type: z.string().max(50).optional(),
});

const messageSchema = z.object({
  type: z.literal('message'),
  roomId: z.string().min(1).max(200),
  content: z.string().max(20_000),
  msgType: z.enum(['text', 'image', 'file']).optional(),
  mediaUrl: z.string().max(4096).optional(),
  replyTo: replyToSchema.optional(),
  isForwarded: z.boolean().optional(),
  threadId: z.string().max(200).optional(),
  targetId: z.string().max(200).optional(),
  // Accepted for backwards compatibility; the server ignores these.
  senderId: z.string().max(200).optional(),
  senderName: z.string().max(200).optional(),
}).strict();

const joinSchema = z.object({
  type: z.literal('join'),
  userId: z.string().max(200).optional(),
  userName: z.string().max(200).optional(),
  roomId: z.string().max(200).optional(),
  token: z.string().max(4096).optional(),
}).strict();

const baseSchema = z.object({ type: z.string().max(100) }).passthrough();

export type ValidationResult =
  | { ok: true; message: any }
  | { ok: false; error: string };

/**
 * Parses and validates an inbound WebSocket payload. Unknown types are
 * rejected, and the high-risk `message` / `join` payloads are validated
 * strictly so malformed data never reaches the handlers.
 */
export function validateClientMessage(raw: string): ValidationResult {
  if (raw.length > MAX_RAW_LENGTH) {
    return { ok: false, error: 'Message too large' };
  }

  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return { ok: false, error: 'Invalid message format' };
  }

  if (typeof json !== 'object' || json === null || Array.isArray(json)) {
    return { ok: false, error: 'Invalid message format' };
  }

  const type = (json as any).type;
  if (typeof type !== 'string' || !KNOWN_TYPES.has(type)) {
    return { ok: false, error: 'Unknown message type' };
  }

  if (type === 'message') {
    const parsed = messageSchema.safeParse(json);
    if (!parsed.success) return { ok: false, error: 'Invalid message payload' };
    return { ok: true, message: parsed.data };
  }

  if (type === 'join') {
    const parsed = joinSchema.safeParse(json);
    if (!parsed.success) return { ok: false, error: 'Invalid join payload' };
    return { ok: true, message: parsed.data };
  }

  const parsed = baseSchema.safeParse(json);
  if (!parsed.success) return { ok: false, error: 'Invalid payload' };
  return { ok: true, message: parsed.data };
}
