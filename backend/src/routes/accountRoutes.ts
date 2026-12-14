import { Router } from 'express';
import { requireAuth, requireAdmin } from '../middleware/requireAuth';
import { mfaService } from '../services/mfaService';
import { securityService } from '../services/securityService';
import { voiceLocationService } from '../services/voiceLocationService';

const router = Router();

// ============================================
// FEATURE: TWO-FACTOR AUTHENTICATION (Legacy - Redirect to MFA)
// ============================================
router.post('/security/2fa/setup', async (req, res) => {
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

router.post('/security/2fa/verify', async (req, res) => {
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

router.post('/security/2fa/disable', async (req, res) => {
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

router.get('/security/2fa/status', async (req, res) => {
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
router.get('/security/sessions', async (req, res) => {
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

router.delete('/security/sessions/:id', async (req, res) => {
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

router.post('/security/sessions/revoke-others', async (req, res) => {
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
router.get('/security/privacy', async (req, res) => {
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

router.patch('/security/privacy', async (req, res) => {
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
router.patch('/messages/:messageId', async (req, res) => {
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

router.delete('/messages/:messageId', async (req, res) => {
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

router.get('/messages/:messageId/edits', requireAuth, async (req, res) => {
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
router.post('/messages/:messageId/star', async (req, res) => {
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

router.delete('/messages/:messageId/star', async (req, res) => {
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

router.get('/messages/starred', async (req, res) => {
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
router.get('/rooms/:roomId/auto-delete', requireAuth, async (req, res) => {
  try {
    const setting = await securityService.getAutoDelete(req.params.roomId);
    res.json({ deleteAfter: setting });
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch auto-delete settings' });
  }
});

router.post('/rooms/:roomId/auto-delete', async (req, res) => {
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
router.post('/voice-messages', async (req, res) => {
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

router.get('/voice-messages/:messageId', requireAuth, async (req, res) => {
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
router.post('/live-location/start', async (req, res) => {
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

router.post('/live-location/stop', async (req, res) => {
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

router.get('/live-location/:roomId', requireAuth, async (req, res) => {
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
router.post('/messages/:messageId/forward', async (req, res) => {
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

router.get('/messages/:messageId/forward-count', async (req, res) => {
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
router.post('/messages/:messageId/report', async (req, res) => {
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

router.get('/reports/pending', async (req, res) => {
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
router.get('/media/settings', async (req, res) => {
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

router.patch('/media/settings', async (req, res) => {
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
router.post('/admin/cleanup/locations', requireAdmin, async (req, res) => {
  try {
    await voiceLocationService.cleanupExpiredLocations();
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: 'Failed to cleanup locations' });
  }
});

router.post('/admin/cleanup/messages', requireAdmin, async (req, res) => {
  try {
    await voiceLocationService.cleanupOldMessages();
    await securityService.runAutoDeleteCleanup();
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: 'Failed to cleanup messages' });
  }
});

export default router;
