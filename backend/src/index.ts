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
import pushRoutes from './routes/pushRoutes';
import authRoutes from './routes/authRoutes';
import featureRoutes from './routes/featureRoutes';
import communityRoutes from './routes/communityRoutes';
import accountRoutes from './routes/accountRoutes';
import coreRoutes from './routes/coreRoutes';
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
app.use('/api/push', pushRoutes);

// Raw body parser for voice uploads (must be before regular body parsers)
app.use('/api/upload/voice', express.raw({ type: 'audio/webm', limit: '10mb' }));

// Google OAuth is handled by Supabase Auth on the client
// (supabase.auth.signInWithOAuth) and bridged to this session by
// POST /api/auth/session.

app.use('/api/auth', authRoutes);
app.use('/api', coreRoutes);

app.get('/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

app.use('/api', featureRoutes);

app.use('/api', communityRoutes);


app.use('/api', accountRoutes);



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
// 7-Day Cleanup Job — runs every 6 hours (DISABLED)
// ============================================

app.use((req, res) => {
  res.status(404).json({ error: 'Not found' });
});

app.use((err: Error, req: express.Request, res: express.Response, next: express.NextFunction) => {
  console.error(err.stack);
  res.status(500).json({ error: 'Internal server error' });
});
