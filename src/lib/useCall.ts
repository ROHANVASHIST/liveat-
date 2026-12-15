import { useCallback, useRef, useState } from 'react';
import { useAgora } from './agora';
import { useCallTimer } from '../components/ui/chat/call-ui';

interface UseCallOptions {
  ws: WebSocket | null;
  currentUserId: string;
  currentUser: string;
  activeChatUserId: string | null;
}

/**
 * Owns call state, the Agora session and the WebSocket call signaling for the
 * active conversation. `onCallEvent` receives the `call:*` socket messages.
 */
export function useCall({ ws, currentUserId, currentUser, activeChatUserId }: UseCallOptions) {
  const [isCallOpen, setIsCallOpen] = useState(false);
  const [isVideoCall, setIsVideoCall] = useState(false);
  const [callDirection, setCallDirection] = useState<'outgoing' | 'incoming'>('outgoing');
  const [isMuted, setIsMuted] = useState(false);
  const [isVideoEnabled, setIsVideoEnabled] = useState(true);
  const [isSpeakerOn, setIsSpeakerOn] = useState(false);
  const [isCallMinimized, setIsCallMinimized] = useState(false);
  const [callId, setCallId] = useState('');
  const [pendingChannel, setPendingChannel] = useState('');
  const [pendingCallId, setPendingCallId] = useState('');
  const [callConnected, setCallConnected] = useState(false);

  const callTimer = useCallTimer();
  const endCallRef = useRef<() => void>(() => {});

  const agora = useAgora({
    onRemoteTrackReady: (userId, mediaType) => {
      agora.playRemoteTrack(userId, mediaType);
    },
    onError: (error) => {
      console.error('Agora error:', error);
      endCallRef.current();
    },
  });

  const startCall = async (video: boolean) => {
    if (!ws || !activeChatUserId) return;
    setIsVideoCall(video);
    setCallDirection('outgoing');
    setIsCallOpen(true);
    setIsMuted(false);
    setIsVideoEnabled(video);
    setIsSpeakerOn(false);
    setIsCallMinimized(false);
    setCallConnected(false);

    const channel = `call_${currentUserId}_${activeChatUserId}_${Date.now()}`;
    await agora.joinChannel(channel, video);

    ws.send(JSON.stringify({
      type: 'call:offer',
      targetId: activeChatUserId,
      channelName: channel,
      userId: currentUserId,
      callerName: currentUser,
      callType: video ? 'video' : 'audio',
    }));
  };

  const acceptCall = async () => {
    if (!ws || !pendingChannel || !pendingCallId) return;
    setIsCallMinimized(false);
    setCallId(pendingCallId);

    await agora.joinChannel(pendingChannel, isVideoCall);
    setCallConnected(true);
    callTimer.start();

    ws.send(JSON.stringify({
      type: 'call:accept',
      callId: pendingCallId,
      userId: currentUserId,
    }));

    setPendingChannel('');
    setPendingCallId('');
  };

  const resetCall = () => {
    agora.leaveChannel();
    setIsCallOpen(false);
    setCallId('');
    setPendingChannel('');
    setPendingCallId('');
    setCallConnected(false);
    callTimer.stop();
    setIsCallMinimized(false);
  };

  const endCall = () => {
    if (ws && callId) {
      ws.send(JSON.stringify({ type: 'call:end', callId, userId: currentUserId }));
    }
    resetCall();
  };
  endCallRef.current = endCall;

  const toggleMute = () => setIsMuted(agora.toggleMic());
  const toggleVideo = () => setIsVideoEnabled(agora.toggleCamera());
  const toggleSpeaker = () => setIsSpeakerOn((s) => !s);
  const toggleMinimize = () => setIsCallMinimized((v) => !v);
  const toggleScreenShare = async () => {
    if (agora.isScreenSharing) {
      await agora.stopScreenShare();
    } else {
      await agora.startScreenShare();
    }
  };

  const handleCallEvent = (data: any) => {
    switch (data.type) {
      case 'call:incoming':
        setIsVideoCall(data.callType === 'video');
        setCallDirection('incoming');
        setPendingChannel(data.channelName || '');
        setPendingCallId(data.callId || '');
        setCallId(data.callId || '');
        setIsCallOpen(true);
        setIsMuted(false);
        setIsVideoEnabled(data.callType === 'video');
        setIsSpeakerOn(false);
        setIsCallMinimized(false);
        setCallConnected(false);
        break;
      case 'call:initiated':
        if (data.callId) setCallId(data.callId);
        break;
      case 'call:accepted':
        setCallConnected(true);
        callTimer.start();
        break;
      case 'call:rejected':
      case 'call:ended':
        resetCall();
        break;
    }
  };

  // Keep the latest handler reachable from the (stable) socket callback.
  const handlerRef = useRef(handleCallEvent);
  handlerRef.current = handleCallEvent;
  const onCallEvent = useCallback((data: any) => handlerRef.current(data), []);

  return {
    isCallOpen,
    isVideoCall,
    callDirection,
    isMuted,
    isVideoEnabled,
    isSpeakerOn,
    isCallMinimized,
    callConnected,
    callSeconds: callTimer.seconds,
    isScreenSharing: agora.isScreenSharing,
    startCall,
    acceptCall,
    endCall,
    toggleMute,
    toggleVideo,
    toggleSpeaker,
    toggleMinimize,
    toggleScreenShare,
    onCallEvent,
  };
}
