import { Router } from 'express';
import crypto from 'crypto';
import { supabase, supabaseAuth } from '../lib/supabase';
import { checkAccountLockout } from '../middleware/authMiddleware';
import { mfaService } from '../services/mfaService';

const router = Router();

router.get('/user', (req, res) => {
  if (req.isAuthenticated()) {
    res.json(req.user);
  } else {
    res.json(null);
  }
});

router.patch('/user', async (req, res) => {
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

router.post('/logout', (req, res) => {
  req.session.destroy(() => {
    res.clearCookie('concierge_session');
    res.json({ success: true });
  });
});

// Exchange a Supabase access token (from the browser client) for a server
// session. This is the single bridge between Supabase Auth and the app.
router.post('/session', async (req, res) => {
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

router.post('/signup', async (req, res) => {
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

router.post('/signin', checkAccountLockout, async (req, res) => {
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
router.post('/verify-mfa-login', async (req, res) => {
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

export default router;
