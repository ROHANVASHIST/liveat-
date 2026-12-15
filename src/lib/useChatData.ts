import { useCallback, useEffect, useState } from 'react';
import { API_BASE_URL } from './api';
import { ChatRoom as ChatRoomModel, ChatUser } from './chat';

/**
 * Loads the room list, user directory and analytics summary. The realtime
 * socket updates the same state through the returned setters.
 */
export function useChatData() {
  const [rooms, setRooms] = useState<ChatRoomModel[]>([]);
  const [users, setUsers] = useState<ChatUser[]>([]);
  const [analytics, setAnalytics] = useState<any>(null);

  const loadData = useCallback(async () => {
    try {
      const [roomsRes, usersRes, analyticsRes] = await Promise.all([
        fetch(`${API_BASE_URL}/api/rooms`),
        fetch(`${API_BASE_URL}/api/users`),
        fetch(`${API_BASE_URL}/api/analytics`)
      ]);

      if (roomsRes.ok) {
        const data = await roomsRes.json();
        setRooms(data.map((room: any) => ({
          id: room.id,
          name: room.name,
          description: room.description,
          onlineUsers: 0,
          type: room.type,
        })));
      }

      if (usersRes.ok) {
        const data = await usersRes.json();
        const mappedUsers = data.map((user: any) => ({
          id: user.id,
          name: user.name,
          avatar: user.avatar,
          status: user.status || 'offline',
          email: user.email,
        })).filter((u: any) => u.id !== 'ai-concierge-node');

        mappedUsers.unshift({
          id: 'ai-concierge-node',
          name: 'Concierge Core',
          avatar: 'https://cdn-icons-png.flaticon.com/512/8649/8649307.png',
          status: 'online',
        });

        setUsers(mappedUsers);
      }

      if (analyticsRes.ok) {
        const data = await analyticsRes.json();
        setAnalytics(data);
      }
    } catch (err) {
      console.error('Failed to load real data:', err);
    }
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  return { rooms, setRooms, users, setUsers, analytics, loadData };
}
