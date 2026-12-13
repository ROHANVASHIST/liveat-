import session from 'express-session';
import createMemoryStore from 'memorystore';
import { Request, Response, NextFunction } from 'express';

// Bounded in-memory session store (the default MemoryStore leaks memory).
// For multi-instance production deployments, swap in a Redis store.
const MemoryStore = createMemoryStore(session);
const sessionStore = new MemoryStore({ checkPeriod: 24 * 60 * 60 * 1000 });

// The session is only a transport for the identity verified by Supabase Auth;
// it is not a second auth system.
export const sessionMiddleware = session({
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
  },
});

/**
 * Hydrates req.user from the session. `isAuthenticated` is kept as a small
 * compatibility shim so existing route checks keep working.
 */
export const loadSessionUser = (req: Request, _res: Response, next: NextFunction) => {
  if (req.session.user) {
    req.user = req.session.user;
  }
  req.isAuthenticated = () => Boolean(req.user);
  next();
};
