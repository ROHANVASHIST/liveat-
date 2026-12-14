import React from 'react';
import { Button } from '../button';
import { cn } from '@/lib/utils';
import {
  SendHorizontal,
  Mic,
  Plus,
  Wand,
  Smile,
  X,
  AtSign,
  Sticker,
  Paperclip
} from 'lucide-react';
import { MentionInput } from './mention-input';
import { CustomEmojiPicker } from '../custom-emoji-picker';

interface Message {
  id: string;
  senderId: string;
  senderName: string;
  content: string;
}

interface MentionUser {
  id: string;
  name: string;
  avatar?: string;
}

interface ChatInputProps {
  value: string;
  onChange: (value: string) => void;
  onSend: () => void;
  isLoading?: boolean;
  placeholder?: string;
  disabled?: boolean;
  onFileSelect?: (file: File) => void;
  onPolish?: () => void;
  isPolishing?: boolean;
  replyTo?: Message | null;
  onCancelReply?: () => void;
  onEmojiSelect?: (emoji: string) => void;
  onStickerSelect?: (url: string) => void;
  users?: MentionUser[];
  pendingFile?: File | null;
  filePreview?: string | null;
  onClearFile?: () => void;
}

const EMOJI_LIST = ['👍', '❤️', '😂', '😮', '😢', '😡', '🎉', '🔥', '✅', '❌', '💯', '👋', '🥳', '😎', '🙏', '💪', '🤝', '✨'];

export const ChatInput: React.FC<ChatInputProps> = ({
  value,
  onChange,
  onSend,
  isLoading,
  disabled,
  onFileSelect,
  onPolish,
  isPolishing,
  replyTo,
  onCancelReply,
  onStickerSelect,
  onEmojiSelect,
  users = [],
  pendingFile,
  filePreview,
  onClearFile,
}) => {
  const [isRecording, setIsRecording] = React.useState(false);
  const [voiceError, setVoiceError] = React.useState('');
  const [showEmojiPicker, setShowEmojiPicker] = React.useState(false);
  const recognitionRef = React.useRef<any>(null);
  const emojiRef = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (emojiRef.current && !emojiRef.current.contains(e.target as Node)) {
        setShowEmojiPicker(false);
      }
    };
    if (showEmojiPicker) {
      document.addEventListener('mousedown', handleClickOutside);
    }
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [showEmojiPicker]);

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files[0]) {
      onFileSelect?.(e.target.files[0]);
    }
  };

  const startSpeechRecognition = () => {
    const SpeechRecognition = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SpeechRecognition) {
      setVoiceError('Voice input is not supported in this browser.');
      return;
    }

    if (isRecording) {
      recognitionRef.current?.stop();
      setIsRecording(false);
      return;
    }

    const baseValue = value;
    const recognition = new SpeechRecognition();
    recognition.continuous = false;
    recognition.interimResults = true;
    recognition.lang = navigator.language || 'en-US';

    recognition.onstart = () => { setIsRecording(true); setVoiceError(''); };
    recognition.onresult = (event: any) => {
      let transcript = '';
      for (let i = event.resultIndex; i < event.results.length; i++) {
        transcript += event.results[i][0].transcript;
      }
      onChange((baseValue ? baseValue + ' ' : '') + transcript);
    };
    recognition.onerror = (event: any) => {
      setIsRecording(false);
      const code = event?.error;
      setVoiceError(
        code === 'not-allowed' ? 'Microphone permission was denied.' :
        code === 'no-speech' ? 'No speech detected.' :
        `Voice input error: ${code || 'unknown'}`
      );
    };
    recognition.onend = () => setIsRecording(false);
    recognition.start();
    recognitionRef.current = recognition;
  };

  const handleEmojiClick = (emoji: string) => {
    onEmojiSelect?.(emoji);
    setShowEmojiPicker(false);
  };

  return (
    <div className="p-4 md:p-6 bg-background border-t border-border mt-auto font-mono">
      <div className="max-w-5xl mx-auto">
        {(pendingFile || filePreview) && (
          <div className="flex items-center gap-3 px-3 py-2 mb-2 border border-primary/30 bg-primary/5">
            {filePreview && pendingFile?.type.startsWith('image/') ? (
              <img src={filePreview} alt="attachment" className="h-10 w-10 object-cover border border-border" />
            ) : (
              <Paperclip size={16} className="text-primary" />
            )}
            <div className="min-w-0 flex-1">
              <p className="text-[11px] font-bold truncate">{pendingFile?.name || 'Attachment'}</p>
              {pendingFile && (
                <p className="text-[9px] text-muted-foreground uppercase">
                  {pendingFile.type || 'file'} · {(pendingFile.size / 1024).toFixed(1)} KB
                </p>
              )}
            </div>
            <button onClick={onClearFile} className="text-muted-foreground hover:text-destructive transition-colors">
              <X size={14} />
            </button>
          </div>
        )}
        {replyTo && onCancelReply && (
          <div className="flex items-center gap-2 px-3 py-1.5 mb-2 border border-primary/30 bg-primary/5 text-[11px] tracking-wider">
            <span className="text-primary/70 uppercase shrink-0">Replying to:</span>
            <span className="text-foreground font-semibold truncate min-w-0">{replyTo.senderName}</span>
            <span className="text-muted-foreground truncate min-w-0">- {replyTo.content}</span>
            <button
              onClick={onCancelReply}
              className="ml-auto shrink-0 h-5 w-5 flex items-center justify-center text-muted-foreground hover:text-primary transition-colors"
            >
              <X size={14} />
            </button>
          </div>
        )}
        <div className="flex items-end gap-3 p-1.5 border border-border bg-muted/10 group focus-within:border-primary/40 transition-all">
          <div className="flex items-center gap-1">
              <input
                type="file"
                id="file-upload"
                className="hidden"
                onChange={handleFileChange}
              />
              <label
                htmlFor="file-upload"
                className="h-10 w-10 flex items-center justify-center cursor-pointer text-muted-foreground hover:text-primary transition-colors border border-transparent hover:border-border"
              >
                <Plus size={18} />
              </label>
          </div>

          <div className="flex-1 min-w-0 pb-1.5">
            <MentionInput
              value={value}
              onChange={onChange}
              onSend={onSend}
              users={users}
              placeholder={isRecording ? "ANALYZING_VOICE..." : "CMD >_  (@ to mention)"}
              disabled={disabled || isLoading}
            />
          </div>

          <div className="flex items-center gap-1.5 pb-1">
              <button
                onClick={startSpeechRecognition}
                className={cn(
                  "h-10 w-10 flex items-center justify-center transition-all border",
                  isRecording ? "text-primary border-primary bg-primary/10" : "text-muted-foreground border-transparent hover:border-border"
                )}
              >
                <Mic size={16} className={cn(isRecording && "animate-pulse")} />
              </button>
              {onPolish && (
                <button
                  onClick={onPolish}
                  disabled={!value.trim() || isPolishing || isLoading}
                  className={cn(
                    "h-10 w-10 flex items-center justify-center transition-all border",
                    isPolishing ? "text-primary border-primary bg-primary/10" : "text-muted-foreground border-transparent hover:border-border disabled:opacity-20"
                  )}
                >
                  <Wand size={16} className={cn(isPolishing && "animate-spin")} />
                </button>
              )}
              {onEmojiSelect && (
                <div className="relative" ref={emojiRef}>
                  <button
                    onClick={() => setShowEmojiPicker(!showEmojiPicker)}
                    className={cn(
                      "h-10 w-10 flex items-center justify-center transition-all border",
                      showEmojiPicker ? "text-primary border-primary bg-primary/10" : "text-muted-foreground border-transparent hover:border-border"
                    )}
                  >
                    <Smile size={16} />
                  </button>
                  <CustomEmojiPicker
                    isOpen={showEmojiPicker}
                    onClose={() => setShowEmojiPicker(false)}
                    onEmojiSelect={(emoji) => {
                      handleEmojiClick(emoji.startsWith('data:') ? '🖼️' : emoji);
                    }}
                  />
                </div>
              )}
              {onStickerSelect && (
                <button
                  onClick={() => onStickerSelect('')}
                  className="h-10 w-10 flex items-center justify-center transition-all border text-muted-foreground border-transparent hover:border-border"
                  title="Stickers"
                >
                  <Sticker size={16} />
                </button>
              )}
              <button
                onClick={onSend}
                disabled={(!value.trim() && !pendingFile) || disabled}
                className={cn(
                  "tech-btn h-10 px-4 flex items-center justify-center gap-2 text-[10px] uppercase tracking-widest",
                  !value.trim() && !pendingFile && "opacity-20 grayscale pointer-events-none"
                )}
              >
                <span className="hidden sm:inline">Execute</span>
                <SendHorizontal size={14} />
              </button>
          </div>
        </div>
        {voiceError && (
          <p className="max-w-5xl mx-auto mt-2 px-2 text-[9px] text-destructive uppercase tracking-widest">{voiceError}</p>
        )}
        <div className="max-w-5xl mx-auto flex justify-between mt-2 opacity-50 px-2">
           <span className="text-[8px] uppercase tracking-[0.2em] text-muted-foreground">Transport: TLS</span>
           <span className="text-[8px] uppercase tracking-[0.2em] text-muted-foreground">Buffer State: {value.length}/4096</span>
        </div>
      </div>
    </div>
  );
};
