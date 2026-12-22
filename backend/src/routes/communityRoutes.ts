import { Router } from 'express';
import { supabase } from '../lib/supabase';
import { requireAuth } from '../middleware/requireAuth';
import { messageService } from '../services/messageService';
import { pinService } from '../services/pinService';
import { blockService } from '../services/blockService';
import { notificationService } from '../services/notificationService';
import { analyticsService } from '../services/analyticsService';
import { broadcastService } from '../services/broadcastService';

const router = Router();

// ============================================
// FEATURE: MESSAGE SEARCH
// ============================================
router.get('/messages/search', requireAuth, async (req, res) => {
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
// FEATURE: THREAD REPLIES
// ============================================
router.get('/messages/:messageId/replies', requireAuth, async (req, res) => {
  try {
    const { data, error } = await supabase
      .from('messages')
      .select('*')
      .eq('thread_id', req.params.messageId)
      .order('created_at', { ascending: true });

    if (error) throw error;

    res.json((data || []).map((msg: any) => ({
      id: msg.id,
      senderId: msg.sender_id,
      senderName: msg.sender_name,
      content: msg.content,
      timestamp: msg.created_at,
      msgType: msg.message_type,
      mediaUrl: msg.media_url,
    })));
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch thread replies' });
  }
});

// ============================================
// FEATURE: MESSAGE PINNING
// ============================================
router.post('/messages/:messageId/pin', async (req, res) => {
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

router.delete('/messages/:messageId/pin', async (req, res) => {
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

router.get('/rooms/:roomId/pinned-messages', async (req, res) => {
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
router.post('/users/:userId/block', async (req, res) => {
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

router.delete('/users/:userId/block', async (req, res) => {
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

router.get('/users/blocked', async (req, res) => {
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

router.get('/users/:userId/check-block', async (req, res) => {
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
router.get('/notifications/settings', async (req, res) => {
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

router.patch('/notifications/settings', async (req, res) => {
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

router.get('/notifications', async (req, res) => {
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

router.post('/notifications/:notificationId/read', async (req, res) => {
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

router.post('/notifications/read-all', async (req, res) => {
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

router.delete('/notifications/:notificationId', async (req, res) => {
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
router.get('/analytics/dashboard', async (req, res) => {
  try {
    const metrics = await analyticsService.getDashboardMetrics();
    res.json(metrics);
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch dashboard metrics' });
  }
});

router.get('/analytics/engagement', async (req, res) => {
  try {
    const { period = '7d' } = req.query;
    const metrics = await analyticsService.getEngagementMetrics(period as string);
    res.json(metrics);
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch engagement metrics' });
  }
});

router.get('/analytics/rooms', async (req, res) => {
  try {
    const metrics = await analyticsService.getRoomMetrics();
    res.json(metrics);
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch room metrics' });
  }
});

router.get('/analytics/heatmap', async (req, res) => {
  try {
    const { period = '7d' } = req.query;
    const heatmap = await analyticsService.getActivityHeatmap(period as string);
    res.json(heatmap);
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch activity heatmap' });
  }
});

router.get('/analytics/content-types', async (req, res) => {
  try {
    const distribution = await analyticsService.getContentTypeDistribution();
    res.json(distribution);
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch content type distribution' });
  }
});

router.get('/analytics/retention', async (req, res) => {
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
router.post('/broadcasts', async (req, res) => {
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

router.get('/broadcasts', async (req, res) => {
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

router.get('/broadcasts/:id', async (req, res) => {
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

router.delete('/broadcasts/:id', async (req, res) => {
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

router.post('/broadcasts/:id/send', async (req, res) => {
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

export default router;
