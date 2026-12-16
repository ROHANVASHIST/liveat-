import { useEffect, useState } from 'react';

const DRAFTS_KEY = 'chat-drafts';

function loadDrafts(): Record<string, string> {
  try {
    return JSON.parse(localStorage.getItem(DRAFTS_KEY) || '{}');
  } catch {
    return {};
  }
}

/**
 * Per-room message drafts, persisted to localStorage and restored when the
 * active room changes.
 */
export function useDrafts(activeRoomId: string, setCurrentMessage: (value: string) => void) {
  const [messageDrafts, setMessageDrafts] = useState<Record<string, string>>(loadDrafts);

  const saveDraft = (roomId: string, value: string) => {
    setMessageDrafts((prev) => {
      const updated = { ...prev, [roomId]: value };
      localStorage.setItem(DRAFTS_KEY, JSON.stringify(updated));
      return updated;
    });
  };

  useEffect(() => {
    setCurrentMessage(messageDrafts[activeRoomId] || '');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeRoomId]);

  return { messageDrafts, saveDraft };
}
