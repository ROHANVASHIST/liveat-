import { Router } from 'express';
import webpush from 'web-push';
import { supabase } from '../lib/supabase';
import { requireAuth } from '../middleware/requireAuth';

const router = Router();

const VAPID_PUBLIC_KEY = process.env.VAPID_PUBLIC_KEY || '';
const VAPID_PRIVATE_KEY = process.env.VAPID_PRIVATE_KEY || '';
const VAPID_SUBJECT = process.env.VAPID_SUBJECT || 'mailto:admin@liveat.local';
const pushConfigured = Boolean(VAPID_PUBLIC_KEY && VAPID_PRIVATE_KEY);

if (pushConfigured) {
  webpush.setVapidDetails(VAPID_SUBJECT, VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY);
}

interface SubscriptionRecord {
  user_id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
}

// Fallback until push_subscriptions exists.
const memorySubscriptions = new Map<string, SubscriptionRecord>();

router.get('/public-key', (_req, res) => {
  res.json({ publicKey: VAPID_PUBLIC_KEY });
});

router.post('/subscribe', requireAuth, async (req, res) => {
  const subscription = req.body?.subscription;
  if (!subscription?.endpoint || !subscription?.keys?.p256dh || !subscription?.keys?.auth) {
    return res.status(400).json({ error: 'Invalid subscription' });
  }

  const record: SubscriptionRecord = {
    user_id: req.user!.id,
    endpoint: subscription.endpoint,
    p256dh: subscription.keys.p256dh,
    auth: subscription.keys.auth,
  };

  memorySubscriptions.set(record.endpoint, record);
  try {
    const { error } = await supabase.from('push_subscriptions').upsert(record, { onConflict: 'endpoint' });
    if (error) console.warn('push_subscriptions persistence unavailable:', error.message);
  } catch (error: any) {
    console.warn('push_subscriptions persistence unavailable:', error?.message);
  }

  res.json({ success: true });
});

router.post('/unsubscribe', requireAuth, async (req, res) => {
  const endpoint = req.body?.endpoint;
  if (endpoint) {
    memorySubscriptions.delete(endpoint);
    try {
      await supabase.from('push_subscriptions').delete().eq('endpoint', endpoint);
    } catch {}
  }
  res.json({ success: true });
});

/** Sends a push to every subscription of a user. Returns the number delivered. */
export async function sendPushToUser(userId: string, payload: { title: string; body: string; url?: string }): Promise<number> {
  if (!pushConfigured) return 0;

  let subscriptions: SubscriptionRecord[] = [...memorySubscriptions.values()].filter((s) => s.user_id === userId);
  try {
    const { data } = await supabase.from('push_subscriptions').select('*').eq('user_id', userId);
    if (data && data.length > 0) {
      subscriptions = data.map((row: any) => ({
        user_id: row.user_id,
        endpoint: row.endpoint,
        p256dh: row.p256dh,
        auth: row.auth,
      }));
    }
  } catch {}

  let delivered = 0;
  await Promise.all(subscriptions.map(async (subscription) => {
    try {
      await webpush.sendNotification(
        { endpoint: subscription.endpoint, keys: { p256dh: subscription.p256dh, auth: subscription.auth } },
        JSON.stringify(payload)
      );
      delivered++;
    } catch (error: any) {
      if (error?.statusCode === 404 || error?.statusCode === 410) {
        memorySubscriptions.delete(subscription.endpoint);
        await supabase.from('push_subscriptions').delete().eq('endpoint', subscription.endpoint);
      }
    }
  }));

  return delivered;
}

export default router;
