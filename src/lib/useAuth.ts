import { useEffect, useState } from 'react';
import { API_BASE_URL, supabase } from './api';

/**
 * Authentication state for the app. Supabase Auth is the source of truth; the
 * backend session is established by exchanging the Supabase access token.
 */
export function useAuth() {
  const [currentUser, setCurrentUser] = useState('');
  const [currentUserEmail, setCurrentUserEmail] = useState('');
  const [currentUserId, setCurrentUserId] = useState(() => `guest_${crypto.randomUUID()}`);
  const [currentUserAvatar, setCurrentUserAvatar] = useState('');
  const [isConnected, setIsConnected] = useState(false);
  const [isLoading, setIsLoading] = useState(true);

  useEffect(() => {
    const bridgeSession = async (accessToken?: string) => {
      if (!accessToken) return;
      try {
        await fetch(`${API_BASE_URL}/api/auth/session`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${accessToken}`,
          },
          credentials: 'include',
        });
      } catch (err) {
        console.error('Failed to bridge Supabase session:', err);
      }
    };

    const applyUser = (user: {
      id: string;
      email?: string;
      user_metadata?: Record<string, any>;
    }) => {
      setCurrentUser(user.user_metadata?.name || user.email?.split('@')?.[0] || '');
      setCurrentUserEmail(user.email || '');
      setCurrentUserId(user.id);
      setCurrentUserAvatar(user.user_metadata?.avatar_url || '');
      setIsConnected(true);
    };

    const checkSupabaseSession = async () => {
      const { data: { session } } = await supabase.auth.getSession();
      if (session?.user) {
        applyUser(session.user);
        await bridgeSession(session.access_token);
      }
    };

    const checkBackendSession = async () => {
      try {
        const response = await fetch(`${API_BASE_URL}/api/auth/user`, {
          credentials: 'include',
        });
        if (response.ok) {
          const user = await response.json();
          if (user) {
            setCurrentUser(user.name);
            setCurrentUserEmail(user.email || '');
            setCurrentUserId(user.id);
            setCurrentUserAvatar(user.avatar);
            setIsConnected(true);
          }
        }
      } catch (err) {
        console.error('Failed to check backend session:', err);
      }
    };

    const initializeSession = async () => {
      setIsLoading(true);
      try {
        // Clean up URL if auth was successful from an OAuth redirect
        const urlParams = new URLSearchParams(window.location.search);
        if (urlParams.get('auth') === 'success') {
          window.history.replaceState({}, document.title, window.location.pathname);
        }
        await Promise.all([checkSupabaseSession(), checkBackendSession()]);
      } finally {
        setIsLoading(false);
      }
    };

    initializeSession();

    const { data: authListener } = supabase.auth.onAuthStateChange((_event, session) => {
      if (session?.user) {
        applyUser(session.user);
        bridgeSession(session.access_token);
      }
    });

    return () => {
      authListener.subscription.unsubscribe();
    };
  }, []);

  const handleJoin = (username: string) => {
    if (username.trim()) {
      setCurrentUser(username);
      setIsConnected(true);
    }
  };

  const handleGoogleLogin = async () => {
    await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: { redirectTo: window.location.origin },
    });
  };

  const handleEmailAuth = async (email: string, password: string, name: string, isSignup: boolean) => {
    const url = isSignup ? `${API_BASE_URL}/api/auth/signup` : `${API_BASE_URL}/api/auth/signin`;
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password, name: isSignup ? name : undefined }),
      credentials: 'include',
    });

    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Authentication failed');

    setCurrentUser(data.name);
    setCurrentUserId(data.id);
    setCurrentUserAvatar(data.avatar);
    setCurrentUserEmail(data.email || email);
    setIsConnected(true);
  };

  const handlePasswordReset = async (email: string) => {
    const response = await fetch(`${API_BASE_URL}/api/auth/reset-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email }),
      credentials: 'include',
    });
    if (!response.ok) {
      const data = await response.json();
      throw new Error(data.error || 'Failed to send reset link');
    }
  };

  const logout = async () => {
    await supabase.auth.signOut();
    await fetch(`${API_BASE_URL}/api/auth/logout`, { method: 'POST', credentials: 'include' });
    setCurrentUser('');
    setCurrentUserId('');
    setIsConnected(false);
  };

  return {
    currentUser,
    setCurrentUser,
    currentUserEmail,
    setCurrentUserEmail,
    currentUserId,
    setCurrentUserId,
    currentUserAvatar,
    setCurrentUserAvatar,
    isConnected,
    setIsConnected,
    isLoading,
    handleJoin,
    handleGoogleLogin,
    handleEmailAuth,
    handlePasswordReset,
    logout,
  };
}
