import { useRef, useState } from 'react';
import { API_BASE_URL } from './api';

interface Operator {
  id: string;
  name: string;
  avatar?: string;
}

interface UseStatusesOptions {
  activeChatUserId: string | null;
  activeRoomId: string;
  currentUserId: string;
  currentUser: string;
  currentUserAvatar: string;
}

/**
 * Status/story state and actions for the currently open conversation.
 */
export function useStatuses({
  activeChatUserId,
  activeRoomId,
  currentUserId,
  currentUser,
  currentUserAvatar,
}: UseStatusesOptions) {
  const [isStatusViewerOpen, setIsStatusViewerOpen] = useState(false);
  const [statuses, setStatuses] = useState<any[]>([]);
  const [statusInitialIndex, setStatusInitialIndex] = useState(0);
  const loadedRef = useRef(false);

  const loadStatuses = async (operators: Operator[]) => {
    if (loadedRef.current) return;
    loadedRef.current = true;
    try {
      const res = await fetch(`${API_BASE_URL}/api/status`, { credentials: 'include' });
      if (!res.ok) return;
      const rows = await res.json();
      setStatuses((prev) => {
        // Keep anything created locally in this session.
        const localIds = new Set(prev.map((s) => s.id));
        const mapped = (rows || [])
          .filter((row: any) => !localIds.has(String(row.id)))
          .map((row: any) => {
            const operator = operators.find((o) => o.id === row.user_id);
            return {
              id: String(row.id),
              userId: row.user_id,
              userName: operator?.name || 'Operator',
              userAvatar: operator?.avatar,
              content: row.content || '',
              mediaUrl: row.media_url,
              type: row.media_url ? 'image' : 'text',
              timestamp: new Date(row.created_at),
              expiresAt: new Date(row.expires_at),
              viewed: false,
              viewers: [],
            };
          });
        return [...prev, ...mapped];
      });
    } catch {}
  };

  const openStatusForUser = (userId: string) => {
    const userStatuses = statuses.filter((s) => s.userId === userId);
    if (userStatuses.length > 0) {
      setStatusInitialIndex(0);
      setIsStatusViewerOpen(true);
    }
  };

  const handleViewStatus = () => {
    openStatusForUser(activeChatUserId || activeRoomId);
  };

  const handleCreateStatus = async (data: { content: string; mediaUrl?: string; type: 'text' | 'image' }) => {
    const newStatus = {
      id: Date.now().toString(),
      userId: currentUserId,
      userName: currentUser,
      userAvatar: currentUserAvatar,
      content: data.content,
      mediaUrl: data.mediaUrl,
      type: data.type,
      timestamp: new Date(),
      expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
      viewed: false,
      viewers: [],
    };
    setStatuses((prev) => [...prev, newStatus]);
    try {
      await fetch(`${API_BASE_URL}/api/status`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(newStatus),
      });
    } catch {}
  };

  const handleMarkStatusViewed = (statusId: string) => {
    setStatuses((prev) => prev.map((s) =>
      s.id === statusId
        ? { ...s, viewed: true, viewers: [...(s.viewers || []), { userId: currentUserId, userName: currentUser, viewedAt: new Date() }] }
        : s
    ));
  };

  const activeUserHasStatus = activeChatUserId
    ? statuses.some((s) => s.userId === activeChatUserId)
    : false;
  const viewerStatuses = statuses.filter((s) => s.userId === (activeChatUserId || activeRoomId));
  const statusUsers = statuses.filter((s) => !s.viewed).map((s) => s.userId);

  return {
    statuses,
    isStatusViewerOpen,
    setIsStatusViewerOpen,
    statusInitialIndex,
    openStatusForUser,
    loadStatuses,
    handleViewStatus,
    handleCreateStatus,
    handleMarkStatusViewed,
    activeUserHasStatus,
    viewerStatuses,
    statusUsers,
  };
}
