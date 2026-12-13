import 'dotenv/config';
import './types/express';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import morgan from 'morgan';
import { WebSocketServer, WebSocket } from 'ws';
import crypto from 'crypto';
import { supabase, supabaseAuth } from './lib/supabase';
import { sessionMiddleware, loadSessionUser } from './middleware/session';
import { messageService } from './services/messageService';
import { pinService } from './services/pinService';
import { blockService } from './services/blockService';
import { notificationService } from './services/notificationService';
import { analyticsService } from './services/analyticsService';
import { broadcastService } from './services/broadcastService';
import { mfaService } from './services/mfaService';
import { securityService } from './services/securityService';
import { voiceLocationService } from './services/voiceLocationService';
import { securityHeaders, sanitizeInput, parameterPollution, corsOptions, securityLogger, preventOpenRedirects } from './security/enhancedSecurity';
import { rateLimiter } from './security/rateLimiter';
import { checkAccountLockout, rateLimitByIP } from './middleware/authMiddleware';
import { requireAuth, requireAdmin } from './middleware/requireAuth';
import { validateClientMessage } from './ws/validate';
import { registerWebSocketHandlers } from './ws/handlers';
import {
  clients,
  broadcastToAll,
  getOnlineUsers,
  broadcastUserCount,
  broadcastOnlineUsers,
  sendToUser,
  sendToRoom,
  notifyUnread,
  setHubServer,
} from './ws/hub';
import securityRoutes from './routes/securityRoutes';
import { encryptionService } from './services/encryptionService';
import { callService } from './services/callService';
import { chatbotService } from './services/chatbotService';
import { scheduleService } from './services/scheduleService';
import { pollService } from './services/pollService';
import { taskService } from './services/taskService';
import { eventService } from './services/eventService';
import { bookmarkService } from './services/bookmarkService';
import { folderService } from './services/folderService';
import { themeService } from './services/themeService';
import { syncService } from './services/syncService';

// In-memory stores for new features

const app = express();
const PORT = process.env.PORT || 3000;

// Apply security middleware
app.use(securityHeaders);
app.use(cors(corsOptions));
app.use(morgan('dev'));
app.use(sanitizeInput);
app.use(parameterPollution);
app.use(securityLogger);
app.use(preventOpenRedirects);
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ limit: '10mb', extended: true }));

app.use(sessionMiddleware);
app.use(loadSessionUser);

// Apply rate limiting to all routes
app.use(rateLimiter);

// Security routes (MFA, Passkeys, Session Management)
app.use('/api/security', securityRoutes);

// Raw body parser for voice uploads (must be before regular body parsers)
app.use('/api/upload/voice', express.raw({ type: 'audio/webm', limit: '10mb' }));

// Google OAuth is handled by Supabase Auth on the client
// (supabase.auth.signInWithOAuth) and bridged to this session by
// POST /api/auth/session.

app.get('/api/auth/user', (req, res) => {
  if (req.isAuthenticated()) {
    res.json(req.user);
  } else {
    res.json(null);
  }
});

app.patch('/api/auth/user', async (req, res) => {
  if (!req.isAuthenticated()) {
    return res.status(401).json({ error: 'Not authenticated' });
  }

  try {
    const userId = (req.user as any).id;
    const { name, avatar } = req.body;

    const { data, error } = await supabase
      .from('users')
      .update({ name, avatar })
      .eq('id', userId)
      .select()
      .single();

    if (error) throw error;
    (req.session as any).user = { ...(req.session as any).user, ...data };
    req.session.save(() => res.json(data));
  } catch (error) {
    res.status(500).json({ error: 'Internal server error' });
  }
});

app.post('/api/auth/logout', (req, res) => {
  req.session.destroy(() => {
    res.clearCookie('concierge_session');
    res.json({ success: true });
  });
});

// Exchange a Supabase access token (from the browser client) for a server
// session. This is the single bridge between Supabase Auth and the app.
app.post('/api/auth/session', async (req, res) => {
  try {
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ')
      ? authHeader.slice(7)
      : req.body?.accessToken;

    if (!token) {
      return res.status(401).json({ error: 'Missing access token' });
    }

    const { data: { user: supaUser }, error: verifyError } = await supabaseAuth.auth.getUser(token);
    if (verifyError || !supaUser) {
      return res.status(401).json({ error: 'Invalid or expired token' });
    }

    let { data: user } = await supabase
      .from('users')
      .select('*')
      .eq('id', supaUser.id)
      .maybeSingle();

    if (!user) {
      const { data: created, error: createError } = await supabase
        .from('users')
        .insert({
          id: supaUser.id,
          email: supaUser.email,
          name: supaUser.user_metadata?.name || supaUser.email?.split('@')[0] || 'User',
          avatar: supaUser.user_metadata?.avatar_url || supaUser.user_metadata?.picture || null,
        })
        .select()
        .single();
      if (createError) {
        console.error('Failed to create user from Supabase session:', createError);
        return res.status(500).json({ error: 'Failed to create user' });
      }
      user = created;
    }

    (req.session as any).user = {
      id: user.id,
      name: user.name,
      email: user.email,
      avatar: user.avatar,
    };
    req.session.save(() => res.json(user));
  } catch (error) {
    console.error('Auth session bridge error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

app.post('/api/auth/signup', async (req, res) => {
  try {
    const { email, password, name } = req.body;

    if (!email || !password || !name) {
      return res.status(400).json({ error: 'Email, password, and name are required' });
    }

    const { data, error } = await supabaseAuth.auth.signUp({
      email,
      password,
      options: {
        data: {
          name,
        },
      },
    });

    if (error) {
      console.error('Supabase SignUp Error:', error);
      return res.status(400).json({ error: error.message });
    }

    const { error: dbError } = await supabase
      .from('users')
      .insert({
        id: data.user?.id,
        email: email,
        name: name,
      });

    if (dbError) {
      console.error('Error inserting user into DB during signup:', dbError);
    }

    const userData = { id: data.user?.id, email: email, name: name, avatar: null };

    (req.session as any).user = userData;
    return req.session.save(() => res.json(userData));
  } catch (error) {
    console.error('Unexpected error in signup route:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

app.post('/api/auth/signin', checkAccountLockout, async (req, res) => {
  try {
    const { email, password } = req.body;
    console.log('Signin attempt for:', email);

    if (!email || !password) {
      return res.status(400).json({ error: 'Email and password are required' });
    }

    const { data, error } = await supabaseAuth.auth.signInWithPassword({
      email,
      password,
    });

    if (error) {
      console.error('Supabase SignIn error:', error);
      
      // Track failed login attempt
      const ip = req.ip || req.socket.remoteAddress || 'unknown';
      await trackFailedLoginAttempt(null, email, ip);
      
      return res.status(401).json({ error: error.message });
    }

    console.log('Supabase signin success for user id:', data.user?.id);

    const { data: user, error: userFetchError } = await supabase
      .from('users')
      .select('*')
      .eq('id', data.user?.id)
      .maybeSingle();

    if (userFetchError) {
      console.error('Error fetching user after signin:', userFetchError);
      return res.status(500).json({ error: userFetchError.message });
    }

    if (!user) {
      console.log('User not found in users table, creating entry...');
      const { data: newUser, error: createError } = await supabase
        .from('users')
        .insert({
          id: data.user?.id,
          email: email,
          name: data.user?.user_metadata?.name || email.split('@')[0],
        })
        .select()
        .single();
      
      if (createError) {
        console.error('Error creating user entry:', createError);
        return res.status(500).json({ error: 'Failed to create user record' });
      }
      
      const mfaEnabled = await mfaService.isMFAEnabled(newUser.id);
      if (mfaEnabled) {
        return res.json({ ...newUser, requiresMFA: true });
      }
      
      return res.json(newUser);
    }

    // Check if user has MFA enabled
    const mfaEnabled = await mfaService.isMFAEnabled(user.id);
    
    if (mfaEnabled) {
      return res.json({ 
        ...user, 
        requiresMFA: true,
        mfaSessionToken: await generateMFASessionToken(user.id)
      });
    }

    // Clear failed login attempts on success
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    await clearFailedLoginAttempts(email, ip);

    return new Promise<void>((resolve) => {
      (req.session as any).user = { id: user.id, name: user.name, email: user.email, avatar: user.avatar };
      req.session.save(() => {
        res.json(user);
        resolve();
      });
    });
  } catch (error) {
    console.error('Unexpected error in signin route:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// MFA verification during login
app.post('/api/auth/verify-mfa-login', async (req, res) => {
  try {
    const { mfaSessionToken, code } = req.body;
    
    if (!mfaSessionToken || !code) {
      return res.status(400).json({ error: 'MFA session token and code are required' });
    }

    const userId = await verifyMFASessionToken(mfaSessionToken);
    if (!userId) {
      return res.status(401).json({ error: 'Invalid or expired MFA session' });
    }

    const verified = await mfaService.verifyMFAToken(userId, code);
    if (!verified) {
      return res.status(401).json({ error: 'Invalid MFA code' });
    }

    const { data: user } = await supabase
      .from('users')
      .select('*')
      .eq('id', userId)
      .single();

    if (!user) {
      return res.status(401).json({ error: 'User not found' });
    }

    (req.session as any).user = { id: user.id, name: user.name, email: user.email, avatar: user.avatar };
    req.session.save(() => res.json(user));
  } catch (error) {
    res.status(500).json({ error: 'Internal server error' });
  }
});

app.get('/api/users', async (req, res) => {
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

app.get('/api/rooms', async (req, res) => {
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

app.get('/api/analytics', async (req, res) => {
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
app.post('/api/ai/chat', rateLimitByIP(20, 60 * 60 * 1000), async (req, res) => {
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

app.get('/api/gifs/trending', async (req, res) => {
  const limit = Math.min(Math.max(parseInt(req.query.limit as string, 10) || 20, 1), 50);
  await proxyTenor(`trending?limit=${limit}`, res);
});

app.get('/api/gifs/search', async (req, res) => {
  const q = String(req.query.q || '').trim();
  if (!q) return res.status(400).json({ error: 'Search query is required' });
  const limit = Math.min(Math.max(parseInt(req.query.limit as string, 10) || 20, 1), 50);
  await proxyTenor(`search?q=${encodeURIComponent(q)}&limit=${limit}`, res);
});

app.post('/api/status', requireAuth, async (req, res) => {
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

app.get('/api/status', async (req, res) => {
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

app.post('/api/messages/:messageId/reactions', requireAuth, async (req, res) => {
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

app.get('/api/messages/:messageId/reactions', async (req, res) => {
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

app.post('/api/upload', requireAuth, express.raw({ type: ['image/*', 'video/*', 'application/*'], limit: '10mb' }), async (req, res) => {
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
app.post('/api/upload/base64', requireAuth, async (req, res) => {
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
app.post('/api/upload/voice', async (req, res) => {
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

app.get('/api/online-count', (req, res) => {
  res.json({ count: clients.size });
});

app.get('/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// ============================================
// NEW FEATURES API ROUTES
// ============================================

// E2EE Encryption
app.get('/api/encryption/key', (req, res) => {
  if (!req.isAuthenticated()) return res.status(401).json({ error: 'Not authenticated' });
  const key = encryptionService.generateKey();
  res.json({ key });
});

app.post('/api/encryption/encrypt', (req, res) => {
  const { text, key } = req.body;
  if (!text || !key) return res.status(400).json({ error: 'Text and key required' });
  const result = encryptionService.encrypt(text, key);
  res.json(result);
});

app.post('/api/encryption/decrypt', (req, res) => {
  const { data, key } = req.body;
  if (!data || !key) return res.status(400).json({ error: 'Data and key required' });
  const result = encryptionService.decrypt(data, key);
  res.json({ text: result });
});

// AI Chatbot
app.post('/api/chatbot/message', async (req, res) => {
  try {
    const { message, userId } = req.body;
    const response = await chatbotService.processMessage(message, userId);
    res.json({ response });
  } catch (error) {
    res.status(500).json({ error: 'Chatbot error' });
  }
});

app.get('/api/chatbot/smart-replies', async (req, res) => {
  try {
    const { message } = req.query;
    const replies = await chatbotService.getSmartReplies(message as string);
    res.json({ replies });
  } catch (error) {
    res.status(500).json({ error: 'Failed to get smart replies' });
  }
});

// Message Scheduling
app.post('/api/schedule/message', async (req, res) => {
  try {
    if (!req.isAuthenticated()) return res.status(401).json({ error: 'Not authenticated' });
    const userId = (req.user as any).id;
    const result = await scheduleService.scheduleMessage({ ...req.body, senderId: userId });
    res.json(result);
  } catch (error) {
    res.status(500).json({ error: 'Failed to schedule message' });
  }
});

app.get('/api/schedule/messages', async (req, res) => {
  try {
    if (!req.isAuthenticated()) return res.status(401).json({ error: 'Not authenticated' });
    const userId = (req.user as any).id;
    const messages = await scheduleService.getUserScheduledMessages(userId);
    res.json(messages);
  } catch (error) {
    res.status(500).json({ error: 'Failed to get scheduled messages' });
  }
});

app.delete('/api/schedule/message/:id', requireAuth, async (req, res) => {
  try {
    await scheduleService.cancelScheduledMessage(req.params.id, req.user!.id);
    res.json({ success: true });
  } catch (error: any) {
    if (error.message === 'NOT_FOUND') return res.status(404).json({ error: 'Scheduled message not found' });
    res.status(500).json({ error: 'Failed to cancel scheduled message' });
  }
});

// Polls
app.post('/api/polls', async (req, res) => {
  try {
    if (!req.isAuthenticated()) return res.status(401).json({ error: 'Not authenticated' });
    const { roomId, question, options, multipleChoice } = req.body;
    const userId = (req.user as any).id;
    const poll = await pollService.createPoll(roomId, userId, question, options, multipleChoice);
    res.json(poll);
  } catch (error) {
    res.status(500).json({ error: 'Failed to create poll' });
  }
});

app.post('/api/polls/:id/vote', async (req, res) => {
  try {
    if (!req.isAuthenticated()) return res.status(401).json({ error: 'Not authenticated' });
    const userId = (req.user as any).id;
    const { optionIndex } = req.body;
    await pollService.vote(req.params.id, userId, optionIndex);
    res.json({ success: true });
  } catch (error) {
    res.status(400).json({ error: 'Failed to vote' });
  }
});

app.get('/api/polls/:id/results', async (req, res) => {
  try {
    const results = await pollService.getResults(req.params.id);
    res.json(results);
  } catch (error) {
    res.status(500).json({ error: 'Failed to get results' });
  }
});

app.get('/api/rooms/:roomId/polls', async (req, res) => {
  try {
    const polls = await pollService.getRoomPolls(req.params.roomId);
    res.json(polls);
  } catch (error) {
    res.status(500).json({ error: 'Failed to get polls' });
  }
});

// Tasks
app.post('/api/tasks', async (req, res) => {
  try {
    if (!req.isAuthenticated()) return res.status(401).json({ error: 'Not authenticated' });
    const { roomId, assignedTo, title, description, priority, dueDate } = req.body;
    const userId = (req.user as any).id;
    const task = await taskService.createTask(roomId, userId, { assignedTo, title, description, priority, dueDate });
    res.json(task);
  } catch (error) {
    res.status(500).json({ error: 'Failed to create task' });
  }
});

app.patch('/api/tasks/:id/status', requireAuth, async (req, res) => {
  try {
    const { status } = req.body;
    await taskService.updateStatus(req.params.id, status, req.user!.id);
    res.json({ success: true });
  } catch (error: any) {
    if (error.message === 'NOT_FOUND') return res.status(404).json({ error: 'Task not found' });
    if (error.message === 'FORBIDDEN') return res.status(403).json({ error: 'Not allowed' });
    res.status(500).json({ error: 'Failed to update task' });
  }
});

app.get('/api/rooms/:roomId/tasks', async (req, res) => {
  try {
    const tasks = await taskService.getRoomTasks(req.params.roomId);
    res.json(tasks);
  } catch (error) {
    res.status(500).json({ error: 'Failed to get tasks' });
  }
});

app.get('/api/tasks', async (req, res) => {
  try {
    if (!req.isAuthenticated()) return res.status(401).json({ error: 'Not authenticated' });
    const userId = (req.user as any).id;
    const tasks = await taskService.getUserTasks(userId);
    res.json(tasks);
  } catch (error) {
    res.status(500).json({ error: 'Failed to get tasks' });
  }
});

// Events
app.post('/api/events', async (req, res) => {
  try {
    if (!req.isAuthenticated()) return res.status(401).json({ error: 'Not authenticated' });
    const { roomId, title, description, eventDate, duration, location } = req.body;
    const userId = (req.user as any).id;
    const event = await eventService.createEvent(roomId, userId, { title, description, eventDate, duration, location });
    res.json(event);
  } catch (error) {
    res.status(500).json({ error: 'Failed to create event' });
  }
});

app.post('/api/events/:id/rsvp', async (req, res) => {
  try {
    if (!req.isAuthenticated()) return res.status(401).json({ error: 'Not authenticated' });
    const userId = (req.user as any).id;
    const { status } = req.body;
    await eventService.rsvp(req.params.id, userId, status);
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: 'Failed to RSVP' });
  }
});

app.get('/api/rooms/:roomId/events', async (req, res) => {
  try {
    const events = await eventService.getRoomEvents(req.params.roomId);
    res.json(events);
  } catch (error) {
    res.status(500).json({ error: 'Failed to get events' });
  }
});

// Bookmarks
app.post('/api/bookmarks', async (req, res) => {
  try {
    if (!req.isAuthenticated()) return res.status(401).json({ error: 'Not authenticated' });
    const userId = (req.user as any).id;
    const { messageId, note } = req.body;
    const bookmark = await bookmarkService.createBookmark(userId, messageId, note);
    res.json(bookmark);
  } catch (error: any) {
    res.status(400).json({ error: error.message });
  }
});

app.get('/api/bookmarks', async (req, res) => {
  try {
    if (!req.isAuthenticated()) return res.status(401).json({ error: 'Not authenticated' });
    const userId = (req.user as any).id;
    const bookmarks = await bookmarkService.getBookmarks(userId);
    res.json(bookmarks);
  } catch (error) {
    res.status(500).json({ error: 'Failed to get bookmarks' });
  }
});

app.delete('/api/bookmarks/:id', requireAuth, async (req, res) => {
  try {
    await bookmarkService.deleteBookmark(req.params.id, req.user!.id);
    res.json({ success: true });
  } catch (error: any) {
    if (error.message === 'NOT_FOUND') return res.status(404).json({ error: 'Bookmark not found' });
    res.status(500).json({ error: 'Failed to delete bookmark' });
  }
});

// Chat Folders
app.post('/api/folders', async (req, res) => {
  try {
    if (!req.isAuthenticated()) return res.status(401).json({ error: 'Not authenticated' });
    const userId = (req.user as any).id;
    const { name, icon, color } = req.body;
    const folder = await folderService.createFolder(userId, name, icon, color);
    res.json(folder);
  } catch (error) {
    res.status(500).json({ error: 'Failed to create folder' });
  }
});

app.get('/api/folders', async (req, res) => {
  try {
    if (!req.isAuthenticated()) return res.status(401).json({ error: 'Not authenticated' });
    const userId = (req.user as any).id;
    const folders = await folderService.getFolders(userId);
    res.json(folders);
  } catch (error) {
    res.status(500).json({ error: 'Failed to get folders' });
  }
});

app.post('/api/folders/:id/rooms', requireAuth, async (req, res) => {
  try {
    const { roomId } = req.body;
    await folderService.addRoomToFolder(req.params.id, roomId, req.user!.id);
    res.json({ success: true });
  } catch (error: any) {
    if (error.message === 'NOT_FOUND') return res.status(404).json({ error: 'Folder not found' });
    res.status(500).json({ error: 'Failed to add room to folder' });
  }
});

app.delete('/api/folders/:id/rooms/:roomId', requireAuth, async (req, res) => {
  try {
    await folderService.removeRoomFromFolder(req.params.id, req.params.roomId, req.user!.id);
    res.json({ success: true });
  } catch (error: any) {
    if (error.message === 'NOT_FOUND') return res.status(404).json({ error: 'Folder not found' });
    res.status(500).json({ error: 'Failed to remove room from folder' });
  }
});

app.get('/api/folders/:id/rooms', requireAuth, async (req, res) => {
  try {
    const rooms = await folderService.getFolderRooms(req.params.id, req.user!.id);
    res.json(rooms);
  } catch (error: any) {
    if (error.message === 'NOT_FOUND') return res.status(404).json({ error: 'Folder not found' });
    res.status(500).json({ error: 'Failed to get folder rooms' });
  }
});

// Themes
app.post('/api/themes', async (req, res) => {
  try {
    if (!req.isAuthenticated()) return res.status(401).json({ error: 'Not authenticated' });
    const userId = (req.user as any).id;
    const { name, colors, background, font } = req.body;
    const theme = await themeService.saveTheme(userId, name, colors, background, font);
    res.json(theme);
  } catch (error) {
    res.status(500).json({ error: 'Failed to save theme' });
  }
});

app.get('/api/themes', async (req, res) => {
  try {
    if (!req.isAuthenticated()) return res.status(401).json({ error: 'Not authenticated' });
    const userId = (req.user as any).id;
    const theme = await themeService.getTheme(userId);
    res.json(theme || {});
  } catch (error) {
    res.status(500).json({ error: 'Failed to get theme' });
  }
});

// Sync
app.post('/api/sync', async (req, res) => {
  try {
    if (!req.isAuthenticated()) return res.status(401).json({ error: 'Not authenticated' });
    const userId = (req.user as any).id;
    const { deviceId, data } = req.body;
    await syncService.syncUserData(userId, deviceId, data);
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: 'Sync failed' });
  }
});

app.get('/api/sync/devices', async (req, res) => {
  try {
    if (!req.isAuthenticated()) return res.status(401).json({ error: 'Not authenticated' });
    const userId = (req.user as any).id;
    const devices = await syncService.getConnectedDevices(userId);
    res.json(devices);
  } catch (error) {
    res.status(500).json({ error: 'Failed to get devices' });
  }
});

app.delete('/api/sync/devices/:id', async (req, res) => {
  try {
    if (!req.isAuthenticated()) return res.status(401).json({ error: 'Not authenticated' });
    const userId = (req.user as any).id;
    await syncService.removeDevice(userId, req.params.id);
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: 'Failed to remove device' });
  }
});

// Read Receipts
app.post('/api/messages/:messageId/read', async (req, res) => {
  try {
    if (!req.isAuthenticated()) return res.status(401).json({ error: 'Not authenticated' });
    const userId = (req.user as any).id;
    await supabase.from('message_read_receipts').upsert({
      message_id: req.params.messageId, user_id: userId, read_at: new Date().toISOString()
    });
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: 'Failed to mark as read' });
  }
});

app.get('/api/messages/:messageId/readers', async (req, res) => {
  try {
    const { data } = await supabase
      .from('message_read_receipts')
      .select('*, users!inner(name)')
      .eq('message_id', req.params.messageId);
    res.json(data || []);
  } catch (error) {
    res.status(500).json({ error: 'Failed to get readers' });
  }
});

// ============================================
// FEATURE: MESSAGE SEARCH
// ============================================
app.get('/api/messages/search', requireAuth, async (req, res) => {
  try {
    const { query, roomId, senderId, limit = 50, offset = 0 } = req.query;

    if (!query) {
      return res.status(400).json({ error: 'Search query is required' });
    }

    const results = await messageService.searchMessages(
      query as string,
      roomId as string,
      senderId as string,
      parseInt(limit as string) || 50,
      parseInt(offset as string) || 0
    );

    res.json(results);
  } catch (error) {
    res.status(500).json({ error: 'Failed to search messages' });
  }
});

// ============================================
// FEATURE: MESSAGE PINNING
// ============================================
app.post('/api/messages/:messageId/pin', async (req, res) => {
  try {
    if (!req.isAuthenticated()) {
      return res.status(401).json({ error: 'Not authenticated' });
    }

    const { messageId } = req.params;
    const { roomId } = req.body;
    const userId = (req.user as any).id;

    if (!roomId) {
      return res.status(400).json({ error: 'Room ID is required' });
    }

    const data = await pinService.pinMessage(messageId, roomId, userId);
    res.json(data);
  } catch (error) {
    res.status(500).json({ error: 'Failed to pin message' });
  }
});

app.delete('/api/messages/:messageId/pin', async (req, res) => {
  try {
    if (!req.isAuthenticated()) {
      return res.status(401).json({ error: 'Not authenticated' });
    }

    const { messageId } = req.params;
    const { roomId } = req.body;

    if (!roomId) {
      return res.status(400).json({ error: 'Room ID is required' });
    }

    const result = await pinService.unpinMessage(messageId, roomId);
    res.json(result);
  } catch (error) {
    res.status(500).json({ error: 'Failed to unpin message' });
  }
});

app.get('/api/rooms/:roomId/pinned-messages', async (req, res) => {
  try {
    const { roomId } = req.params;
    const pinnedMessages = await pinService.getPinnedMessages(roomId);
    res.json(pinnedMessages);
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch pinned messages' });
  }
});

// ============================================
// FEATURE: USER BLOCKING
// ============================================
app.post('/api/users/:userId/block', async (req, res) => {
  try {
    if (!req.isAuthenticated()) {
      return res.status(401).json({ error: 'Not authenticated' });
    }

    const { userId } = req.params;
    const { reason } = req.body;
    const blockerId = (req.user as any).id;

    const data = await blockService.blockUser(blockerId, userId, reason);
    res.json(data);
  } catch (error: any) {
    res.status(400).json({ error: error.message || 'Failed to block user' });
  }
});

app.delete('/api/users/:userId/block', async (req, res) => {
  try {
    if (!req.isAuthenticated()) {
      return res.status(401).json({ error: 'Not authenticated' });
    }

    const { userId } = req.params;
    const blockerId = (req.user as any).id;

    const result = await blockService.unblockUser(blockerId, userId);
    res.json(result);
  } catch (error) {
    res.status(500).json({ error: 'Failed to unblock user' });
  }
});

app.get('/api/users/blocked', async (req, res) => {
  try {
    if (!req.isAuthenticated()) {
      return res.status(401).json({ error: 'Not authenticated' });
    }

    const userId = (req.user as any).id;
    const blockedUsers = await blockService.getBlockedUsers(userId);
    res.json(blockedUsers);
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch blocked users' });
  }
});

app.get('/api/users/:userId/check-block', async (req, res) => {
  try {
    const { userId } = req.params;
    let blockerId = null;

    if (req.isAuthenticated()) {
      blockerId = (req.user as any).id;
    }

    if (!blockerId) {
      return res.json({ isBlocked: false });
    }

    const isBlocked = await blockService.isUserBlocked(blockerId, userId);
    res.json({ isBlocked });
  } catch (error) {
    res.status(500).json({ error: 'Failed to check block status' });
  }
});

// ============================================
// FEATURE: NOTIFICATIONS
// ============================================
app.get('/api/notifications/settings', async (req, res) => {
  try {
    if (!req.isAuthenticated()) {
      return res.status(401).json({ error: 'Not authenticated' });
    }

    const userId = (req.user as any).id;
    const settings = await notificationService.getOrCreateSettings(userId);
    res.json(settings);
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch notification settings' });
  }
});

app.patch('/api/notifications/settings', async (req, res) => {
  try {
    if (!req.isAuthenticated()) {
      return res.status(401).json({ error: 'Not authenticated' });
    }

    const userId = (req.user as any).id;
    const settings = await notificationService.updateSettings(userId, req.body);
    res.json(settings);
  } catch (error) {
    res.status(500).json({ error: 'Failed to update notification settings' });
  }
});

app.get('/api/notifications', async (req, res) => {
  try {
    if (!req.isAuthenticated()) {
      return res.status(401).json({ error: 'Not authenticated' });
    }

    const userId = (req.user as any).id;
    const { unread = false } = req.query;

    const notifications = unread
      ? await notificationService.getUnreadNotifications(userId)
      : await notificationService.getAllNotifications(userId);

    res.json(notifications);
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch notifications' });
  }
});

app.post('/api/notifications/:notificationId/read', async (req, res) => {
  try {
    if (!req.isAuthenticated()) {
      return res.status(401).json({ error: 'Not authenticated' });
    }

    const { notificationId } = req.params;
    const notification = await notificationService.markAsRead(notificationId);
    res.json(notification);
  } catch (error) {
    res.status(500).json({ error: 'Failed to mark notification as read' });
  }
});

app.post('/api/notifications/read-all', async (req, res) => {
  try {
    if (!req.isAuthenticated()) {
      return res.status(401).json({ error: 'Not authenticated' });
    }

    const userId = (req.user as any).id;
    const result = await notificationService.markAllAsRead(userId);
    res.json(result);
  } catch (error) {
    res.status(500).json({ error: 'Failed to mark all notifications as read' });
  }
});

app.delete('/api/notifications/:notificationId', async (req, res) => {
  try {
    if (!req.isAuthenticated()) {
      return res.status(401).json({ error: 'Not authenticated' });
    }

    const { notificationId } = req.params;
    const result = await notificationService.deleteNotification(notificationId);
    res.json(result);
  } catch (error) {
    res.status(500).json({ error: 'Failed to delete notification' });
  }
});

// ============================================
// FEATURE: ADVANCED ANALYTICS
// ============================================
app.get('/api/analytics/dashboard', async (req, res) => {
  try {
    const metrics = await analyticsService.getDashboardMetrics();
    res.json(metrics);
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch dashboard metrics' });
  }
});

app.get('/api/analytics/engagement', async (req, res) => {
  try {
    const { period = '7d' } = req.query;
    const metrics = await analyticsService.getEngagementMetrics(period as string);
    res.json(metrics);
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch engagement metrics' });
  }
});

app.get('/api/analytics/rooms', async (req, res) => {
  try {
    const metrics = await analyticsService.getRoomMetrics();
    res.json(metrics);
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch room metrics' });
  }
});

app.get('/api/analytics/heatmap', async (req, res) => {
  try {
    const { period = '7d' } = req.query;
    const heatmap = await analyticsService.getActivityHeatmap(period as string);
    res.json(heatmap);
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch activity heatmap' });
  }
});

app.get('/api/analytics/content-types', async (req, res) => {
  try {
    const distribution = await analyticsService.getContentTypeDistribution();
    res.json(distribution);
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch content type distribution' });
  }
});

app.get('/api/analytics/retention', async (req, res) => {
  try {
    const retention = await analyticsService.getUserRetention();
    res.json(retention);
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch user retention' });
  }
});

// ============================================
// FEATURE: BROADCAST LISTS
// ============================================
app.post('/api/broadcasts', async (req, res) => {
  try {
    if (!req.isAuthenticated()) {
      return res.status(401).json({ error: 'Not authenticated' });
    }
    const { name, recipientIds } = req.body;
    const userId = (req.user as any).id;
    const broadcast = await broadcastService.createBroadcast(name, userId, recipientIds);
    res.json(broadcast);
  } catch (error) {
    res.status(500).json({ error: 'Failed to create broadcast' });
  }
});

app.get('/api/broadcasts', async (req, res) => {
  try {
    if (!req.isAuthenticated()) {
      return res.status(401).json({ error: 'Not authenticated' });
    }
    const userId = (req.user as any).id;
    const broadcasts = await broadcastService.getUserBroadcasts(userId);
    res.json(broadcasts);
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch broadcasts' });
  }
});

app.get('/api/broadcasts/:id', async (req, res) => {
  try {
    if (!req.isAuthenticated()) {
      return res.status(401).json({ error: 'Not authenticated' });
    }
    const broadcast = await broadcastService.getBroadcastDetails(req.params.id);
    res.json(broadcast);
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch broadcast details' });
  }
});

app.delete('/api/broadcasts/:id', async (req, res) => {
  try {
    if (!req.isAuthenticated()) {
      return res.status(401).json({ error: 'Not authenticated' });
    }
    const userId = (req.user as any).id;
    const result = await broadcastService.deleteBroadcast(req.params.id, userId);
    res.json(result);
  } catch (error) {
    res.status(500).json({ error: 'Failed to delete broadcast' });
  }
});

app.post('/api/broadcasts/:id/send', async (req, res) => {
  try {
    if (!req.isAuthenticated()) {
      return res.status(401).json({ error: 'Not authenticated' });
    }
    const { content, roomId } = req.body;
    const user = req.user as any;
    const message = await broadcastService.sendBroadcastMessage(
      req.params.id,
      user.id,
      user.name,
      content,
      roomId
    );
    res.json(message);
  } catch (error) {
    res.status(500).json({ error: 'Failed to send broadcast' });
  }
});

// ============================================
// FEATURE: TWO-FACTOR AUTHENTICATION (Legacy - Redirect to MFA)
// ============================================
app.post('/api/security/2fa/setup', async (req, res) => {
  try {
    if (!req.isAuthenticated()) {
      return res.status(401).json({ error: 'Not authenticated' });
    }
    const userId = (req.user as any).id;
    const userEmail = (req.user as any).email || 'user@example.com';
    const result = await mfaService.setupMFA(userId, userEmail);
    res.json({
      secret: result.secret,
      qrCode: result.qrCodeDataUrl,
      backupCodes: result.backupCodes,
    });
  } catch (error) {
    res.status(500).json({ error: 'Failed to setup 2FA' });
  }
});

app.post('/api/security/2fa/verify', async (req, res) => {
  try {
    if (!req.isAuthenticated()) {
      return res.status(401).json({ error: 'Not authenticated' });
    }
    const userId = (req.user as any).id;
    const { code } = req.body;
    const result = await mfaService.verifyAndEnableMFA(userId, code);
    res.json({ success: true, message: 'MFA enabled successfully' });
  } catch (error: any) {
    res.status(400).json({ error: error.message || 'Failed to verify 2FA' });
  }
});

app.post('/api/security/2fa/disable', async (req, res) => {
  try {
    if (!req.isAuthenticated()) {
      return res.status(401).json({ error: 'Not authenticated' });
    }
    const userId = (req.user as any).id;
    const { code } = req.body;
    await mfaService.disableMFA(userId, code);
    res.json({ success: true });
  } catch (error: any) {
    res.status(400).json({ error: error.message || 'Failed to disable 2FA' });
  }
});

app.get('/api/security/2fa/status', async (req, res) => {
  try {
    if (!req.isAuthenticated()) {
      return res.status(401).json({ error: 'Not authenticated' });
    }
    const userId = (req.user as any).id;
    const enabled = await mfaService.isMFAEnabled(userId);
    res.json({ enabled });
  } catch (error) {
    res.status(500).json({ error: 'Failed to check 2FA status' });
  }
});

// ============================================
// FEATURE: SESSION MANAGEMENT
// ============================================
app.get('/api/security/sessions', async (req, res) => {
  try {
    if (!req.isAuthenticated()) {
      return res.status(401).json({ error: 'Not authenticated' });
    }
    const userId = (req.user as any).id;
    const sessions = await securityService.getUserSessions(userId);
    res.json(sessions);
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch sessions' });
  }
});

app.delete('/api/security/sessions/:id', async (req, res) => {
  try {
    if (!req.isAuthenticated()) {
      return res.status(401).json({ error: 'Not authenticated' });
    }
    const userId = (req.user as any).id;
    await securityService.revokeSession(req.params.id, userId);
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: 'Failed to revoke session' });
  }
});

app.post('/api/security/sessions/revoke-others', async (req, res) => {
  try {
    if (!req.isAuthenticated()) {
      return res.status(401).json({ error: 'Not authenticated' });
    }
    const userId = (req.user as any).id;
    const currentSessionId = req.body.currentSessionId;
    await securityService.revokeOtherSessions(userId, currentSessionId);
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: 'Failed to revoke other sessions' });
  }
});

// ============================================
// FEATURE: PRIVACY SETTINGS
// ============================================
app.get('/api/security/privacy', async (req, res) => {
  try {
    if (!req.isAuthenticated()) {
      return res.status(401).json({ error: 'Not authenticated' });
    }
    const userId = (req.user as any).id;
    const settings = await securityService.getPrivacySettings(userId);
    res.json(settings);
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch privacy settings' });
  }
});

app.patch('/api/security/privacy', async (req, res) => {
  try {
    if (!req.isAuthenticated()) {
      return res.status(401).json({ error: 'Not authenticated' });
    }
    const userId = (req.user as any).id;
    const settings = await securityService.updatePrivacySettings(userId, req.body);
    res.json(settings);
  } catch (error) {
    res.status(500).json({ error: 'Failed to update privacy settings' });
  }
});

// ============================================
// FEATURE: MESSAGE EDITING & DELETION
// ============================================
app.patch('/api/messages/:messageId', async (req, res) => {
  try {
    if (!req.isAuthenticated()) {
      return res.status(401).json({ error: 'Not authenticated' });
    }
    const { messageId } = req.params;
    const { content, oldContent } = req.body;
    const userId = (req.user as any).id;
    const message = await securityService.editMessage(messageId, userId, content, oldContent);
    res.json(message);
  } catch (error: any) {
    res.status(400).json({ error: error.message || 'Failed to edit message' });
  }
});

app.delete('/api/messages/:messageId', async (req, res) => {
  try {
    if (!req.isAuthenticated()) {
      return res.status(401).json({ error: 'Not authenticated' });
    }
    const { messageId } = req.params;
    const { deleteFor } = req.body;
    const userId = (req.user as any).id;
    await securityService.deleteMessage(messageId, userId, deleteFor);
    res.json({ success: true });
  } catch (error: any) {
    res.status(400).json({ error: error.message || 'Failed to delete message' });
  }
});

app.get('/api/messages/:messageId/edits', requireAuth, async (req, res) => {
  try {
    const edits = await securityService.getMessageEditHistory(req.params.messageId);
    res.json(edits);
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch edit history' });
  }
});

// ============================================
// FEATURE: STARRED MESSAGES
// ============================================
app.post('/api/messages/:messageId/star', async (req, res) => {
  try {
    if (!req.isAuthenticated()) {
      return res.status(401).json({ error: 'Not authenticated' });
    }
    const { messageId } = req.params;
    const { roomId } = req.body;
    const userId = (req.user as any).id;
    const starred = await securityService.starMessage(messageId, userId, roomId);
    res.json(starred);
  } catch (error) {
    res.status(500).json({ error: 'Failed to star message' });
  }
});

app.delete('/api/messages/:messageId/star', async (req, res) => {
  try {
    if (!req.isAuthenticated()) {
      return res.status(401).json({ error: 'Not authenticated' });
    }
    const { messageId } = req.params;
    const userId = (req.user as any).id;
    await securityService.unstarMessage(messageId, userId);
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: 'Failed to unstar message' });
  }
});

app.get('/api/messages/starred', async (req, res) => {
  try {
    if (!req.isAuthenticated()) {
      return res.status(401).json({ error: 'Not authenticated' });
    }
    const userId = (req.user as any).id;
    const starred = await securityService.getStarredMessages(userId);
    res.json(starred);
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch starred messages' });
  }
});

// ============================================
// FEATURE: AUTO-DELETE SETTINGS
// ============================================
app.get('/api/rooms/:roomId/auto-delete', requireAuth, async (req, res) => {
  try {
    const setting = await securityService.getAutoDelete(req.params.roomId);
    res.json({ deleteAfter: setting });
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch auto-delete settings' });
  }
});

app.post('/api/rooms/:roomId/auto-delete', async (req, res) => {
  try {
    if (!req.isAuthenticated()) {
      return res.status(401).json({ error: 'Not authenticated' });
    }
    const { roomId } = req.params;
    const { deleteAfter } = req.body;
    const userId = (req.user as any).id;
    const setting = await securityService.setAutoDelete(roomId, userId, deleteAfter);
    res.json(setting);
  } catch (error) {
    res.status(500).json({ error: 'Failed to set auto-delete' });
  }
});

// ============================================
// FEATURE: VOICE MESSAGES
// ============================================
app.post('/api/voice-messages', async (req, res) => {
  try {
    if (!req.isAuthenticated()) {
      return res.status(401).json({ error: 'Not authenticated' });
    }
    const { messageId, duration, audioUrl, audioPath, waveformData } = req.body;
    const userId = (req.user as any).id;
    const voiceMessage = await voiceLocationService.saveVoiceMessage(messageId, userId, {
      duration,
      audioUrl,
      audioPath,
      waveformData,
    });
    res.json(voiceMessage);
  } catch (error) {
    res.status(500).json({ error: 'Failed to save voice message' });
  }
});

app.get('/api/voice-messages/:messageId', requireAuth, async (req, res) => {
  try {
    const voiceMessage = await voiceLocationService.getVoiceMessage(req.params.messageId);
    res.json(voiceMessage || null);
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch voice message' });
  }
});

// ============================================
// FEATURE: LIVE LOCATION
// ============================================
app.post('/api/live-location/start', async (req, res) => {
  try {
    if (!req.isAuthenticated()) {
      return res.status(401).json({ error: 'Not authenticated' });
    }
    const userId = (req.user as any).id;
    const { roomId, latitude, longitude, accuracy } = req.body;
    const location = await voiceLocationService.startLiveLocation(userId, roomId, {
      latitude,
      longitude,
      accuracy,
    });
    res.json(location);
  } catch (error) {
    res.status(500).json({ error: 'Failed to start live location' });
  }
});

app.post('/api/live-location/stop', async (req, res) => {
  try {
    if (!req.isAuthenticated()) {
      return res.status(401).json({ error: 'Not authenticated' });
    }
    const userId = (req.user as any).id;
    const { roomId } = req.body;
    await voiceLocationService.stopLiveLocation(userId, roomId);
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: 'Failed to stop live location' });
  }
});

app.get('/api/live-location/:roomId', requireAuth, async (req, res) => {
  try {
    const locations = await voiceLocationService.getActiveLocations(req.params.roomId);
    res.json(locations);
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch live locations' });
  }
});

// ============================================
// FEATURE: MESSAGE FORWARDING
// ============================================
app.post('/api/messages/:messageId/forward', async (req, res) => {
  try {
    if (!req.isAuthenticated()) {
      return res.status(401).json({ error: 'Not authenticated' });
    }
    const userId = (req.user as any).id;
    const forward = await voiceLocationService.trackForward(req.params.messageId, userId);
    res.json(forward);
  } catch (error) {
    res.status(500).json({ error: 'Failed to track forward' });
  }
});

app.get('/api/messages/:messageId/forward-count', async (req, res) => {
  try {
    const count = await voiceLocationService.getForwardCount(req.params.messageId);
    res.json({ count });
  } catch (error) {
    res.status(500).json({ error: 'Failed to get forward count' });
  }
});

// ============================================
// FEATURE: MESSAGE REPORTS
// ============================================
app.post('/api/messages/:messageId/report', async (req, res) => {
  try {
    if (!req.isAuthenticated()) {
      return res.status(401).json({ error: 'Not authenticated' });
    }
    const userId = (req.user as any).id;
    const { reason, description } = req.body;
    const report = await voiceLocationService.reportMessage(req.params.messageId, userId, {
      reason,
      description,
    });
    res.json(report);
  } catch (error) {
    res.status(500).json({ error: 'Failed to report message' });
  }
});

app.get('/api/reports/pending', async (req, res) => {
  try {
    if (!req.isAuthenticated()) {
      return res.status(401).json({ error: 'Not authenticated' });
    }
    const reports = await voiceLocationService.getPendingReports();
    res.json(reports);
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch reports' });
  }
});

// ============================================
// FEATURE: MEDIA SETTINGS
// ============================================
app.get('/api/media/settings', async (req, res) => {
  try {
    if (!req.isAuthenticated()) {
      return res.status(401).json({ error: 'Not authenticated' });
    }
    const userId = (req.user as any).id;
    const settings = await voiceLocationService.getMediaSettings(userId);
    res.json(settings);
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch media settings' });
  }
});

app.patch('/api/media/settings', async (req, res) => {
  try {
    if (!req.isAuthenticated()) {
      return res.status(401).json({ error: 'Not authenticated' });
    }
    const userId = (req.user as any).id;
    const settings = await voiceLocationService.updateMediaSettings(userId, req.body);
    res.json(settings);
  } catch (error) {
    res.status(500).json({ error: 'Failed to update media settings' });
  }
});

// ============================================
// MAINTENANCE ENDPOINTS
// ============================================
app.post('/api/admin/cleanup/locations', requireAdmin, async (req, res) => {
  try {
    await voiceLocationService.cleanupExpiredLocations();
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: 'Failed to cleanup locations' });
  }
});

app.post('/api/admin/cleanup/messages', requireAdmin, async (req, res) => {
  try {
    await voiceLocationService.cleanupOldMessages();
    await securityService.runAutoDeleteCleanup();
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: 'Failed to cleanup messages' });
  }
});


const server = app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});

const wss = new WebSocketServer({ 
  server,
  verifyClient: (info, cb) => {
    cb(true);
  }
});
setHubServer(wss);


registerWebSocketHandlers(wss);

// ============================================
// BRUTE FORCE PROTECTION HELPERS
// ============================================

async function trackFailedLoginAttempt(userId: string | null, email: string, ipAddress: string) {
  try {
    const { data: existing } = await supabase
      .from('failed_login_attempts')
      .select('*')
      .eq('email', email)
      .eq('ip_address', ipAddress)
      .maybeSingle();

    if (existing) {
      const newCount = existing.attempt_count + 1;
      let lockedUntil = null;
      
      if (newCount >= 15) {
        lockedUntil = new Date(Date.now() + 60 * 60 * 1000).toISOString();
      } else if (newCount >= 10) {
        lockedUntil = new Date(Date.now() + 15 * 60 * 1000).toISOString();
      } else if (newCount >= 5) {
        lockedUntil = new Date(Date.now() + 5 * 60 * 1000).toISOString();
      }

      await supabase
        .from('failed_login_attempts')
        .update({
          attempt_count: newCount,
          locked_until: lockedUntil,
          updated_at: new Date().toISOString(),
        })
        .eq('id', existing.id);
    } else {
      await supabase
        .from('failed_login_attempts')
        .insert({
          user_id: userId,
          email,
          ip_address: ipAddress,
          attempt_count: 1,
        });
    }
  } catch (error) {
    console.error('Error tracking failed login:', error);
  }
}

async function clearFailedLoginAttempts(email: string, ipAddress: string) {
  try {
    await supabase
      .from('failed_login_attempts')
      .delete()
      .eq('email', email)
      .eq('ip_address', ipAddress);
  } catch (error) {
    console.error('Error clearing failed login attempts:', error);
  }
}

// ============================================
// MFA SESSION TOKEN HELPERS
// ============================================

const mfaSessionTokens = new Map<string, { userId: string; expiresAt: number }>();

async function generateMFASessionToken(userId: string): Promise<string> {
  const token = crypto.randomBytes(32).toString('hex');
  mfaSessionTokens.set(token, {
    userId,
    expiresAt: Date.now() + 5 * 60 * 1000,
  });
  return token;
}

async function verifyMFASessionToken(token: string): Promise<string | null> {
  const session = mfaSessionTokens.get(token);
  if (!session) return null;
  
  if (session.expiresAt < Date.now()) {
    mfaSessionTokens.delete(token);
    return null;
  }
  
  mfaSessionTokens.delete(token);
  return session.userId;
}

setInterval(() => {
  const now = Date.now();
  for (const [token, session] of mfaSessionTokens.entries()) {
    if (session.expiresAt < now) {
      mfaSessionTokens.delete(token);
    }
  }
}, 60 * 1000);

// ============================================
// 7-Day Cleanup Job — runs every 6 hours (DISABLED)
// ============================================

app.use((req, res) => {
  res.status(404).json({ error: 'Not found' });
});

app.use((err: Error, req: express.Request, res: express.Response, next: express.NextFunction) => {
  console.error(err.stack);
  res.status(500).json({ error: 'Internal server error' });
});
