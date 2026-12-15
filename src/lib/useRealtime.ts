import { useEffect, useRef, useState } from 'react';
import { supabase } from './api';

export type ConnectionStatus = 'connected' | 'connecting' | 'disconnected' | 'reconnecting';

interface UseRealtimeOptions {
  enabled: boolean;
  currentUser: string;
  currentUserId: string;
  activeRoomId: string;
  onEvent: (data: any, socket: WebSocket) => void;
}

/**
 * Owns the WebSocket connection to the chat server. The connection is
 * re-established when the active room or identity changes.
 */
export function useRealtime({ enabled, currentUser, currentUserId, activeRoomId, onEvent }: UseRealtimeOptions) {
  const [ws, setWs] = useState<WebSocket | null>(null);
  const [connectionStatus, setConnectionStatus] = useState<ConnectionStatus>('disconnected');
  const reconnectAttemptRef = useRef(0);
  const onEventRef = useRef(onEvent);
  onEventRef.current = onEvent;

  useEffect(() => {
    if (!enabled) return;

    const rawUrl = import.meta.env.VITE_BACKEND_URL || `${window.location.hostname}:3000`;
    const protocol = window.location.protocol === 'https:' || rawUrl.includes(':443') ? 'wss:' : 'ws:';
    const hostPart = rawUrl.replace(/^https?:\/\//, '');
    const wsUrl = rawUrl.startsWith('ws') ? rawUrl : `${protocol}//${hostPart}`;

    setConnectionStatus('connecting');
    const socket = new WebSocket(wsUrl);

    socket.onopen = async () => {
      setConnectionStatus('connected');
      reconnectAttemptRef.current = 0;
      const { data: { session } } = await supabase.auth.getSession();
      socket.send(JSON.stringify({
        type: 'join',
        userId: currentUserId || currentUser,
        userName: currentUser,
        roomId: activeRoomId,
        token: session?.access_token,
      }));
    };

    socket.onmessage = (event) => {
      try {
        onEventRef.current(JSON.parse(event.data), socket);
      } catch (err) {
        console.error('Failed to handle realtime event:', err);
      }
    };

    socket.onclose = () => {
      setConnectionStatus('disconnected');
    };

    socket.onerror = () => {
      setConnectionStatus('reconnecting');
    };

    setWs(socket);

    return () => {
      socket.close();
    };
  }, [enabled, currentUser, currentUserId, activeRoomId]);

  return { ws, connectionStatus };
}
