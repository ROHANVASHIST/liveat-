import { Request, Response, NextFunction } from 'express';
import { createClient } from '@supabase/supabase-js';

const supabase = createClient(
  process.env.SUPABASE_URL!,
  process.env.SUPABASE_SECRET_KEY!
);

/**
 * Requires an authenticated user. Identity is established by the
 * Supabase-backed session (or a verified Supabase token) in index.ts.
 */
export const requireAuth = (req: Request, res: Response, next: NextFunction) => {
  if (req.user?.id) return next();
  return res.status(401).json({ error: 'Not authenticated' });
};

/**
 * Requires an administrator. Admins are either listed in ADMIN_EMAILS or have
 * role = 'admin' on their users row.
 */
export const requireAdmin = async (req: Request, res: Response, next: NextFunction) => {
  if (!req.user?.id) {
    return res.status(401).json({ error: 'Not authenticated' });
  }

  const adminEmails = (process.env.ADMIN_EMAILS || '')
    .split(',')
    .map((email) => email.trim().toLowerCase())
    .filter(Boolean);

  if (req.user.email && adminEmails.includes(req.user.email.toLowerCase())) {
    return next();
  }

  const { data } = await supabase
    .from('users')
    .select('role')
    .eq('id', req.user.id)
    .maybeSingle();

  if (data?.role === 'admin') return next();

  return res.status(403).json({ error: 'Admin access required' });
};
