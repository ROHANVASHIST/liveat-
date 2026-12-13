import 'dotenv/config';
import './types/express';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import morgan from 'morgan';
import session from 'express-session';
import createMemoryStore from 'memorystore';
import { WebSocketServer, WebSocket } from 'ws';
import { createClient } from '@supabase/supabase-js';
import crypto from 'crypto';
import CryptoJS from 'crypto-js';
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
const savedMessages = new Map<string, any>();
const pinnedConversations = new Map<string, any>();
const roomMuteSettings = new Map<string, any>();
const messageReminders = new Map<string, any>();
const userStatuses = new Map<string, { userId: string; status: string; statusText: string }>();

const app = express();
const PORT = process.env.PORT || 3000;

console.log('Initializing Supabase with URL:', process.env.SUPABASE_URL);
console.log('Publishable Key:', process.env.SUPABASE_PUBLISHABLE_KEY ? 'Present' : 'Missing');
console.log('Secret Key:', process.env.SUPABASE_SECRET_KEY ? 'Present' : 'Missing');

const supabaseAuth = createClient(
  process.env.SUPABASE_URL!,
  process.env.SUPABASE_PUBLISHABLE_KEY!
);

const supabase = createClient(
  process.env.SUPABASE_URL!,
  process.env.SUPABASE_SECRET_KEY!
);

// --- Legacy message migration ---------------------------------------------
// Messages created before the client-side AES layer was removed are stored as
// CryptoJS ciphertext. The server decrypts them on read and rewrites the row as
// plaintext. Remove this fallback once the migration has run.
const LEGACY_MESSAGE_KEY =
  process.env.LEGACY_MESSAGE_KEY || 'Concierge-Core-Secure-V1-Protocol-Key-7749';

function decryptLegacyContent(content: string): string {
  if (!content || !content.startsWith('U2FsdGVkX1')) return content;
  try {
    const text = CryptoJS.AES.decrypt(content, LEGACY_MESSAGE_KEY).toString(CryptoJS.enc.Utf8);
    return text || content;
  } catch {
    return content;
  }
}

function migrateLegacyMessages(rows: any[]) {
  rows
    .filter((row) => typeof row.content === 'string' && row.content.startsWith('U2FsdGVkX1'))
    .forEach((row) => {
      const plain = decryptLegacyContent(row.content);
      if (plain === row.content) return;
      (async () => {
        const { error } = await supabase
          .from('messages')
          .update({ content: plain })
          .eq('id', row.id);
        if (error) console.warn('Legacy message migration failed for', row.id, error.message);
      })();
    });
}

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

// Bounded in-memory session store (the default MemoryStore leaks memory).
// For multi-instance production deployments, swap in a Redis store.
const MemoryStore = createMemoryStore(session);
const sessionStore = new MemoryStore({ checkPeriod: 24 * 60 * 60 * 1000 });

// Secure session configuration. The session is only a transport for the
// identity verified by Supabase Auth; it is not a second auth system.
const sessionMiddleware = session({
  store: sessionStore,
  secret: process.env.SESSION_SECRET || 'liveat-secret-key-change-in-production',
  name: 'concierge_session',
  resave: false,
  saveUninitialized: false,
  rolling: true,
  cookie: {
    secure: process.env.NODE_ENV === 'production',
    httpOnly: true,
    sameSite: 'strict',
    maxAge: 24 * 60 * 60 * 1000,
  }
});
app.use(sessionMiddleware);

// Hydrate req.user from the session. `isAuthenticated` is kept as a small
// compatibility shim so existing route checks keep working.
app.use((req, _res, next) => {
  const sessionUser = (req.session as any)?.user;
  if (sessionUser) {
    (req as any).user = sessionUser;
  }
  (req as any).isAuthenticated = () => Boolean((req as any).user);
  next();
});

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

interface Client {
  id: string;
  name: string;
  ws: WebSocket;
  authenticated: boolean;
  roomId: string;
  joinedAt: Date;
  messageCount: number;
  lastMessageTime: number;
}

const clients: Map<string, Client> = new Map();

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
        const { data: msg } = await supabase
          .from('messages')
          .insert(insertData)
          .select()
          .single();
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
        isForwarded: message.isForwarded || false,
      });
      notifyUnread(message.roomId, senderId, senderName);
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
        pinnedConversations.set(`${client.id}_${message.conversationId}`, {
          userId: client.id,
          conversationId: message.conversationId,
          conversationName: message.conversationName,
          pinnedAt: new Date().toISOString(),
        });
      }
    } else if (message.type === 'conversation:unpin') {
      const client = clients.get(clientId);
      if (client) {
        pinnedConversations.delete(`${client.id}_${message.conversationId}`);
      }
    } else if (message.type === 'message:save') {
      const client = clients.get(clientId);
      if (client) {
        savedMessages.set(`${client.id}_${message.messageId}`, {
          userId: client.id,
          messageId: message.messageId,
          content: message.content,
          senderName: message.senderName,
          roomId: message.roomId,
          savedAt: new Date().toISOString(),
        });
        ws.send(JSON.stringify({ type: 'message:saved', messageId: message.messageId }));
      }
    } else if (message.type === 'message:unsave') {
      const client = clients.get(clientId);
      if (client) {
        savedMessages.delete(`${client.id}_${message.messageId}`);
        ws.send(JSON.stringify({ type: 'message:unsaved', messageId: message.messageId }));
      }
    } else if (message.type === 'message:remind') {
      const client = clients.get(clientId);
      if (client) {
        const remindAt = new Date(Date.now() + (message.minutes || 5) * 60 * 1000);
        messageReminders.set(`${client.id}_${message.messageId}`, {
          userId: client.id,
          messageId: message.messageId,
          content: message.content,
          senderName: message.senderName,
          roomId: message.roomId,
          remindAt,
        });
        setTimeout(() => {
          const reminder = messageReminders.get(`${client.id}_${message.messageId}`);
          if (reminder) {
            sendToUser(client!.id, {
              type: 'message:reminder',
              messageId: reminder.messageId,
              content: reminder.content,
              senderName: reminder.senderName,
              roomId: reminder.roomId,
            });
            messageReminders.delete(`${client.id}_${message.messageId}`);
          }
        }, message.minutes * 60 * 1000);
        ws.send(JSON.stringify({ type: 'message:reminder_set', messageId: message.messageId, minutes: message.minutes }));
      }
    } else if (message.type === 'room:mute') {
      const client = clients.get(clientId);
      if (client) {
        roomMuteSettings.set(`${client.id}_${message.roomId}`, {
          userId: client.id,
          roomId: message.roomId,
          muted: message.muted,
          duration: message.duration || 'always',
          mutedAt: new Date().toISOString(),
        });
        ws.send(JSON.stringify({ type: 'room:muted', roomId: message.roomId, muted: message.muted }));
      }
    } else if (message.type === 'init:saved') {
      const client = clients.get(clientId);
      if (client) {
        const userSaved: any[] = [];
        savedMessages.forEach((s) => {
          if (s.userId === client!.id) userSaved.push(s);
        });
        ws.send(JSON.stringify({ type: 'saved:messages', messages: userSaved }));
      }
    } else if (message.type === 'init:pinned') {
      const client = clients.get(clientId);
      if (client) {
        const userPinned: any[] = [];
        pinnedConversations.forEach((p) => {
          if (p.userId === client!.id) userPinned.push(p);
        });
        ws.send(JSON.stringify({ type: 'pinned:conversations', conversations: userPinned }));
      }
    } else if (message.type === 'init:muted') {
      const client = clients.get(clientId);
      if (client) {
        const userMuted: any[] = [];
        roomMuteSettings.forEach((m) => {
          if (m.userId === client!.id) userMuted.push(m);
        });
        ws.send(JSON.stringify({ type: 'muted:rooms', mutedRooms: userMuted }));
      }
    } else if (message.type === 'init:status') {
      const client = clients.get(clientId);
      if (client) {
        const userStatus = userStatuses.get(client.id);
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
    } else if (message.type === 'call:offer' || message.type === 'call:answer' || message.type === 'call:ice-candidate') {
      sendToUser(message.targetId, {
        type: message.type,
        callId: message.callId,
        userId: message.userId,
        data: message.data,
      });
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

function broadcastToAll(data: object) {
  const message = JSON.stringify(data);
  wss.clients.forEach((client) => {
    if (client.readyState === WebSocket.OPEN) {
      client.send(message);
    }
  });
}

function getOnlineUsers(): { id: string; name: string }[] {
  const seen = new Map<string, string>();
  clients.forEach((c) => {
    if (!seen.has(c.id)) {
      seen.set(c.id, c.name);
    }
  });
  return Array.from(seen.entries()).map(([id, name]) => ({ id, name }));
}

// Deliver a payload to every connection currently joined to a room.
function sendToRoom(roomId: string, data: object) {
  const message = JSON.stringify(data);
  clients.forEach((c) => {
    if (c.roomId === roomId && c.ws.readyState === WebSocket.OPEN) {
      c.ws.send(message);
    }
  });
}

// Tell connections outside a room that there is new activity, without leaking
// the message content to them.
function notifyUnread(roomId: string, senderId: string, senderName: string) {
  const message = JSON.stringify({
    type: 'message:unread',
    roomId,
    senderId,
    senderName,
    timestamp: new Date().toISOString(),
  });
  clients.forEach((c) => {
    if (c.roomId !== roomId && c.id !== senderId && c.ws.readyState === WebSocket.OPEN) {
      c.ws.send(message);
    }
  });
}

function broadcastUserCount() {
  broadcastToAll({
    type: 'user_count',
    count: getOnlineUsers().length,
  });
}

function broadcastOnlineUsers() {
  broadcastToAll({
    type: 'online_users',
    users: getOnlineUsers(),
  });
}

function sendToUser(userId: string, data: object): boolean {
  const message = JSON.stringify(data);
  let sent = false;
  clients.forEach((c) => {
    if (c.id === userId && c.ws !== null && c.ws.readyState === WebSocket.OPEN) {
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