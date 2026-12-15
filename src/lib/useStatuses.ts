import { useState } from 'react';
import { API_BASE_URL } from './api';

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
    handleViewStatus,
    handleCreateStatus,
    handleMarkStatusViewed,
    activeUserHasStatus,
    viewerStatuses,
    statusUsers,
  };
}
