import { Router } from 'express';
import { supabase } from '../lib/supabase';
import { requireAuth } from '../middleware/requireAuth';
import { pollService } from '../services/pollService';
import { taskService } from '../services/taskService';
import { eventService } from '../services/eventService';
import { bookmarkService } from '../services/bookmarkService';
import { folderService } from '../services/folderService';
import { themeService } from '../services/themeService';
import { syncService } from '../services/syncService';

const router = Router();

// Polls
router.post('/polls', async (req, res) => {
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

router.post('/polls/:id/vote', async (req, res) => {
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

router.get('/polls/:id/results', async (req, res) => {
  try {
    const results = await pollService.getResults(req.params.id);
    res.json(results);
  } catch (error) {
    res.status(500).json({ error: 'Failed to get results' });
  }
});

router.get('/rooms/:roomId/polls', async (req, res) => {
  try {
    const polls = await pollService.getRoomPolls(req.params.roomId);
    res.json(polls);
  } catch (error) {
    res.status(500).json({ error: 'Failed to get polls' });
  }
});

// Tasks
router.post('/tasks', async (req, res) => {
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

router.patch('/tasks/:id/status', requireAuth, async (req, res) => {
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

router.get('/rooms/:roomId/tasks', async (req, res) => {
  try {
    const tasks = await taskService.getRoomTasks(req.params.roomId);
    res.json(tasks);
  } catch (error) {
    res.status(500).json({ error: 'Failed to get tasks' });
  }
});

router.get('/tasks', async (req, res) => {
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
router.post('/events', async (req, res) => {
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

router.post('/events/:id/rsvp', async (req, res) => {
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

router.get('/rooms/:roomId/events', async (req, res) => {
  try {
    const events = await eventService.getRoomEvents(req.params.roomId);
    res.json(events);
  } catch (error) {
    res.status(500).json({ error: 'Failed to get events' });
  }
});

// Bookmarks
router.post('/bookmarks', async (req, res) => {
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

router.get('/bookmarks', async (req, res) => {
  try {
    if (!req.isAuthenticated()) return res.status(401).json({ error: 'Not authenticated' });
    const userId = (req.user as any).id;
    const bookmarks = await bookmarkService.getBookmarks(userId);
    res.json(bookmarks);
  } catch (error) {
    res.status(500).json({ error: 'Failed to get bookmarks' });
  }
});

router.delete('/bookmarks/:id', requireAuth, async (req, res) => {
  try {
    await bookmarkService.deleteBookmark(req.params.id, req.user!.id);
    res.json({ success: true });
  } catch (error: any) {
    if (error.message === 'NOT_FOUND') return res.status(404).json({ error: 'Bookmark not found' });
    res.status(500).json({ error: 'Failed to delete bookmark' });
  }
});

// Chat Folders
router.post('/folders', async (req, res) => {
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

router.get('/folders', async (req, res) => {
  try {
    if (!req.isAuthenticated()) return res.status(401).json({ error: 'Not authenticated' });
    const userId = (req.user as any).id;
    const folders = await folderService.getFolders(userId);
    res.json(folders);
  } catch (error) {
    res.status(500).json({ error: 'Failed to get folders' });
  }
});

router.post('/folders/:id/rooms', requireAuth, async (req, res) => {
  try {
    const { roomId } = req.body;
    await folderService.addRoomToFolder(req.params.id, roomId, req.user!.id);
    res.json({ success: true });
  } catch (error: any) {
    if (error.message === 'NOT_FOUND') return res.status(404).json({ error: 'Folder not found' });
    res.status(500).json({ error: 'Failed to add room to folder' });
  }
});

router.delete('/folders/:id/rooms/:roomId', requireAuth, async (req, res) => {
  try {
    await folderService.removeRoomFromFolder(req.params.id, req.params.roomId, req.user!.id);
    res.json({ success: true });
  } catch (error: any) {
    if (error.message === 'NOT_FOUND') return res.status(404).json({ error: 'Folder not found' });
    res.status(500).json({ error: 'Failed to remove room from folder' });
  }
});

router.get('/folders/:id/rooms', requireAuth, async (req, res) => {
  try {
    const rooms = await folderService.getFolderRooms(req.params.id, req.user!.id);
    res.json(rooms);
  } catch (error: any) {
    if (error.message === 'NOT_FOUND') return res.status(404).json({ error: 'Folder not found' });
    res.status(500).json({ error: 'Failed to get folder rooms' });
  }
});

// Themes
router.post('/themes', async (req, res) => {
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

router.get('/themes', async (req, res) => {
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
router.post('/sync', async (req, res) => {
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

router.get('/sync/devices', async (req, res) => {
  try {
    if (!req.isAuthenticated()) return res.status(401).json({ error: 'Not authenticated' });
    const userId = (req.user as any).id;
    const devices = await syncService.getConnectedDevices(userId);
    res.json(devices);
  } catch (error) {
    res.status(500).json({ error: 'Failed to get devices' });
  }
});

router.delete('/sync/devices/:id', async (req, res) => {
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
router.post('/messages/:messageId/read', async (req, res) => {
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

router.get('/messages/:messageId/readers', async (req, res) => {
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

export default router;
