import { Router } from 'express';
import express from 'express';
import { supabase } from '../lib/supabase';
import { requireAuth } from '../middleware/requireAuth';
import { rateLimitByIP } from '../middleware/authMiddleware';
import { clients } from '../ws/hub';
import { encryptionService } from '../services/encryptionService';
import { chatbotService } from '../services/chatbotService';
import { scheduleService } from '../services/scheduleService';

const router = Router();

router.get('/users', async (req, res) => {
  try {
    const { data: users, error } = await supabase
      .from('users')
      .select('*')
      .order('name');

    if (error) {
      console.warn('Supabase error fetching users, using defaults:', error.message);
      return res.json([]);
    }
    res.json(users || []);
  } catch (error) {
    console.warn('Users endpoint error, using defaults:');
    res.json([]);
  }
});

router.get('/rooms', async (req, res) => {
  try {
    const { data: rooms, error } = await supabase
      .from('rooms')
      .select('*')
      .order('name');

    if (error) {
      console.warn('Supabase error fetching rooms:', error.message);
      return res.json([]);
    }
    res.json(rooms || []);
  } catch (error: any) {
    console.warn('Rooms endpoint error:', error.message);
    res.json([]);
  }
});

router.get('/analytics', async (req, res) => {
  try {
    const [{ count: totalChats }, { count: totalUsers }] = await Promise.all([
      supabase.from('messages').select('*', { count: 'exact', head: true }),
      supabase.from('users').select('*', { count: 'exact', head: true }),
    ]);

    res.json({
      totalChats: totalChats ?? 0,
      activeAgents: totalUsers ?? 0,
    });
  } catch (error) {
    console.warn('Analytics endpoint error:', error);
    res.status(500).json({ error: 'Failed to fetch analytics' });
  }
});

// ============================================
// AI proxy (keeps the OpenRouter key server-side)
// ============================================
const OPENROUTER_API_KEY = process.env.OPENROUTER_API_KEY || '';
const AI_MODEL = process.env.AI_MODEL || 'nvidia/nemotron-3-super-120b-a12b:free';

// Guests can use the AI concierge too, so this is rate-limited by IP instead
// of requiring a session (the provider key still never reaches the client).
router.post('/ai/chat', rateLimitByIP(20, 60 * 60 * 1000), async (req, res) => {
  if (!OPENROUTER_API_KEY) {
    return res.status(503).json({ error: 'AI is not configured' });
  }

  const { prompt, systemPrompt } = req.body || {};
  if (typeof prompt !== 'string' || !prompt.trim()) {
    return res.status(400).json({ error: 'prompt is required' });
  }

  try {
    const messages: { role: string; content: string }[] = [];
    if (systemPrompt) {
      messages.push({ role: 'system', content: String(systemPrompt).slice(0, 4000) });
    }
    messages.push({ role: 'user', content: prompt.slice(0, 20000) });

    const response = await fetch('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${OPENROUTER_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ model: AI_MODEL, messages }),
    });

    if (!response.ok) {
      console.error('AI provider error', response.status, await response.text());
      return res.status(502).json({ error: 'AI provider request failed' });
    }

    const data = await response.json() as any;
    res.json({ content: data.choices?.[0]?.message?.content || '' });
  } catch (error) {
    console.error('AI proxy error:', error);
    res.status(502).json({ error: 'AI service unavailable' });
  }
});

// ============================================
// Tenor GIF proxy (keeps the API key server-side)
// ============================================
const TENOR_API_KEY = process.env.TENOR_API_KEY || '';

async function proxyTenor(path: string, res: express.Response) {
  if (!TENOR_API_KEY) {
    return res.status(503).json({ error: 'GIF search is not configured' });
  }
  try {
    const response = await fetch(`https://tenor.googleapis.com/v2/${path}&key=${encodeURIComponent(TENOR_API_KEY)}`);
    if (!response.ok) {
      return res.status(response.status).json({ error: 'GIF provider error' });
    }
    res.json(await response.json());
  } catch (error) {
    console.error('Tenor proxy error:', error);
    res.status(502).json({ error: 'GIF service unavailable' });
  }
}

router.get('/gifs/trending', async (req, res) => {
  const limit = Math.min(Math.max(parseInt(req.query.limit as string, 10) || 20, 1), 50);
  await proxyTenor(`trending?limit=${limit}`, res);
});

router.get('/gifs/search', async (req, res) => {
  const q = String(req.query.q || '').trim();
  if (!q) return res.status(400).json({ error: 'Search query is required' });
  const limit = Math.min(Math.max(parseInt(req.query.limit as string, 10) || 20, 1), 50);
  await proxyTenor(`search?q=${encodeURIComponent(q)}&limit=${limit}`, res);
});

router.post('/status', requireAuth, async (req, res) => {
  try {
    const { content, mediaUrl } = req.body;
    const userId = (req.user as any)?.id;

    const { data, error } = await supabase
      .from('status_updates')
      .insert({
        user_id: userId,
        content,
        media_url: mediaUrl,
      })
      .select()
      .single();

    if (error) throw error;
    res.json(data);
  } catch (error) {
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.get('/status', async (req, res) => {
  try {
    const { data: status, error } = await supabase
      .from('status_updates')
      .select('*')
      .gte('expires_at', new Date().toISOString())
      .order('created_at', { ascending: false });

    if (error) throw error;
    res.json(status);
  } catch (error) {
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.post('/messages/:messageId/reactions', requireAuth, async (req, res) => {
  try {
    const { messageId } = req.params;
    const { emoji } = req.body;
    const userId = (req.user as any)?.id;
    const userName = (req.user as any)?.name;

    const { data, error } = await supabase
      .from('message_reactions')
      .upsert({
        message_id: messageId,
        user_id: userId,
        user_name: userName,
        emoji,
      }, {
        onConflict: 'message_id,user_id,emoji'
      })
      .select()
      .single();

    if (error) throw error;
    res.json(data);
  } catch (error) {
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.get('/messages/:messageId/reactions', async (req, res) => {
  try {
    const { messageId } = req.params;

    const { data: reactions, error } = await supabase
      .from('message_reactions')
      .select('*')
      .eq('message_id', messageId);

    if (error) throw error;
    res.json(reactions);
  } catch (error) {
    res.status(500).json({ error: 'Internal server error' });
  }
});

// ============================================
// Media Upload Endpoint
// ============================================
const ALLOWED_UPLOAD_MIME =
  /^(image\/(png|jpe?g|gif|webp)|video\/(mp4|webm|quicktime)|application\/pdf)$/i;
const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

router.post('/upload', requireAuth, express.raw({ type: ['image/*', 'video/*', 'application/*'], limit: '10mb' }), async (req, res) => {
  try {
    const contentType = (req.headers['content-type'] || '').split(';')[0];
    if (!ALLOWED_UPLOAD_MIME.test(contentType)) {
      return res.status(415).json({ error: 'Unsupported file type' });
    }
    if (!req.body || req.body.length === 0) {
      return res.status(400).json({ error: 'No data provided' });
    }
    if (req.body.length > MAX_UPLOAD_BYTES) {
      return res.status(413).json({ error: 'File too large' });
    }
    const ext = contentType.split('/')[1] || 'bin';
    const fileName = `${Date.now()}-${Math.random().toString(36).slice(2)}.${ext}`;
    const filePath = `uploads/${fileName}`;

    const { data, error } = await supabase.storage
      .from('chat-media')
      .upload(filePath, req.body, {
        contentType,
        upsert: false,
      });

    if (error) {
      console.error('Upload error:', error);
      return res.status(500).json({ error: error.message });
    }

    const { data: urlData } = supabase.storage
      .from('chat-media')
      .getPublicUrl(filePath);

    res.json({ url: urlData.publicUrl, path: filePath });
  } catch (error) {
    console.error('Upload error:', error);
    res.status(500).json({ error: 'Upload failed' });
  }
});

// JSON-based upload for base64 media (used by the frontend)
router.post('/upload/base64', requireAuth, async (req, res) => {
  try {
    const { base64Data, contentType, fileName: originalName } = req.body;

    if (!base64Data) {
      return res.status(400).json({ error: 'No data provided' });
    }

    const base64Clean = base64Data.replace(/^data:[^;]+;base64,/, '');
    const buffer = Buffer.from(base64Clean, 'base64');

    const mimeType = (contentType || '').split(';')[0];
    if (!ALLOWED_UPLOAD_MIME.test(mimeType)) {
      return res.status(415).json({ error: 'Unsupported file type' });
    }
    if (buffer.length > MAX_UPLOAD_BYTES) {
      return res.status(413).json({ error: 'File too large' });
    }

    const ext = mimeType.split('/')[1] || 'bin';
    const fileName = `${Date.now()}-${Math.random().toString(36).slice(2)}.${ext}`;
    const filePath = `uploads/${fileName}`;

    const { data, error } = await supabase.storage
      .from('chat-media')
      .upload(filePath, buffer, {
        contentType: mimeType,
        upsert: false,
      });

    if (error) {
      console.error('Base64 upload error:', error);
      return res.status(500).json({ error: error.message });
    }

    const { data: urlData } = supabase.storage
      .from('chat-media')
      .getPublicUrl(filePath);

    res.json({ url: urlData.publicUrl, path: filePath });
  } catch (error) {
    console.error('Base64 upload error:', error);
    res.status(500).json({ error: 'Upload failed' });
  }
});

// Voice message upload (multipart/form-data)
router.post('/upload/voice', async (req, res) => {
  try {
    if (!req.isAuthenticated()) {
      return res.status(401).json({ error: 'Not authenticated' });
    }

    const audioBuffer = req.body;
    
    if (!audioBuffer || audioBuffer.length === 0) {
      return res.status(400).json({ error: 'No audio data provided' });
    }

    const fileName = `voice-${Date.now()}-${Math.random().toString(36).slice(2)}.webm`;
    const filePath = `voice-messages/${fileName}`;

    const { data, error } = await supabase.storage
      .from('chat-media')
      .upload(filePath, audioBuffer, {
        contentType: 'audio/webm',
        upsert: false,
      });

    if (error) {
      console.error('Voice upload error:', error);
      return res.status(500).json({ error: error.message });
    }

    const { data: urlData } = supabase.storage
      .from('chat-media')
      .getPublicUrl(filePath);

    res.json({ url: urlData.publicUrl, path: filePath });
  } catch (error) {
    console.error('Voice upload error:', error);
    res.status(500).json({ error: 'Voice upload failed' });
  }
});

router.get('/online-count', (req, res) => {
  res.json({ count: clients.size });
});

// ============================================
// NEW FEATURES API ROUTES
// ============================================

// E2EE Encryption
router.get('/encryption/key', (req, res) => {
  if (!req.isAuthenticated()) return res.status(401).json({ error: 'Not authenticated' });
  const key = encryptionService.generateKey();
  res.json({ key });
});

router.post('/encryption/encrypt', (req, res) => {
  const { text, key } = req.body;
  if (!text || !key) return res.status(400).json({ error: 'Text and key required' });
  const result = encryptionService.encrypt(text, key);
  res.json(result);
});

router.post('/encryption/decrypt', (req, res) => {
  const { data, key } = req.body;
  if (!data || !key) return res.status(400).json({ error: 'Data and key required' });
  const result = encryptionService.decrypt(data, key);
  res.json({ text: result });
});

// AI Chatbot
router.post('/chatbot/message', async (req, res) => {
  try {
    const { message, userId } = req.body;
    const response = await chatbotService.processMessage(message, userId);
    res.json({ response });
  } catch (error) {
    res.status(500).json({ error: 'Chatbot error' });
  }
});

router.get('/chatbot/smart-replies', async (req, res) => {
  try {
    const { message } = req.query;
    const replies = await chatbotService.getSmartReplies(message as string);
    res.json({ replies });
  } catch (error) {
    res.status(500).json({ error: 'Failed to get smart replies' });
  }
});

// Message Scheduling
router.post('/schedule/message', async (req, res) => {
  try {
    if (!req.isAuthenticated()) return res.status(401).json({ error: 'Not authenticated' });
    const userId = (req.user as any).id;
    const result = await scheduleService.scheduleMessage({ ...req.body, senderId: userId });
    res.json(result);
  } catch (error) {
    res.status(500).json({ error: 'Failed to schedule message' });
  }
});

router.get('/schedule/messages', async (req, res) => {
  try {
    if (!req.isAuthenticated()) return res.status(401).json({ error: 'Not authenticated' });
    const userId = (req.user as any).id;
    const messages = await scheduleService.getUserScheduledMessages(userId);
    res.json(messages);
  } catch (error) {
    res.status(500).json({ error: 'Failed to get scheduled messages' });
  }
});

router.delete('/schedule/message/:id', requireAuth, async (req, res) => {
  try {
    await scheduleService.cancelScheduledMessage(req.params.id, req.user!.id);
    res.json({ success: true });
  } catch (error: any) {
    if (error.message === 'NOT_FOUND') return res.status(404).json({ error: 'Scheduled message not found' });
    res.status(500).json({ error: 'Failed to cancel scheduled message' });
  }
});

export default router;
