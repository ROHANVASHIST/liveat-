import React, { useState, useMemo, useEffect, useCallback } from 'react';
import { Avatar, AvatarFallback, AvatarImage } from '../avatar';
import { cn } from '@/lib/utils';
import { DndContext, closestCenter, DragEndEvent, PointerSensor, useSensor, useSensors } from '@dnd-kit/core';
import { SortableContext, verticalListSortingStrategy, useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { restrictToVerticalAxis } from '@dnd-kit/modifiers';
import { 
  MessageSquare,
  BarChart3,
  Settings,
  Plus,
  Terminal,
  Activity,
  ChevronRight,
  Hash,
  Users,
  Search,
  Circle,
  Clock,
  Languages,
  GripVertical
} from 'lucide-react';

interface ChatUser {
  id: string;
  name: string;
  avatar?: string;
  status: 'online' | 'offline' | 'away';
  lastMessage?: string;
  lastMessageTime?: Date;
}

interface ChatRoom {
  id: string;
  name: string;
  description: string;
}

interface ChatListProps {
  rooms: ChatRoom[];
  users: ChatUser[];
  currentRoomId?: string;
  activeChatUserId?: string;
  currentUserId?: string;
  onSelectRoom: (roomId: string) => void;
  onSelectUser: (userId: string) => void;
  onSelectNav?: (nav: string) => void;
  onAddContact?: () => void;
  onOpenProfile: () => void;
  onCreateRoom?: () => void;
  typingUsers?: string[];
  roomUnreadCounts?: Record<string, number>;
  onStatusClick?: (userId: string) => void;
  statusUsers?: string[];
  pinnedConversations?: Set<string>;
  onPinConversation?: (id: string, name: string) => void;
  onSetStatus?: () => void;
  currentUserStatus?: string;
  currentUserStatusText?: string;
  onLanguageSelect?: () => void;
}

const getRelativeTime = (date: Date): string => {
  const now = new Date();
  const diffMs = now.getTime() - new Date(date).getTime();
  const mins = Math.floor(diffMs / 60000);
  if (mins < 1) return 'now';
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d`;
  return `${Math.floor(days / 7)}w`;
};

export const ChatList: React.FC<ChatListProps> = ({
  rooms,
  users,
  currentRoomId,
  activeChatUserId,
  currentUserId,
  onSelectRoom,
  onSelectUser,
  onSelectNav,
  onOpenProfile,
  onCreateRoom,
  typingUsers = [],
  roomUnreadCounts = {},
  onStatusClick,
  statusUsers = [],
  pinnedConversations = new Set(),
  onPinConversation,
  onSetStatus,
  onLanguageSelect,
  currentUserStatus = 'online',
  currentUserStatusText = '',
}) => {
  const [activeNav, setActiveNav] = useState('messages');
  const [sidebarSection, setSidebarSection] = useState<'rooms' | 'contacts'>('rooms');
  const [searchQuery, setSearchQuery] = useState('');
  const currentUserData = users.find(u => u.id === currentUserId);
  const onlineCount = users.filter(u => u.status === 'online').length;

  const STORAGE_KEY = 'chat-list-order';

  const getInitialOrder = useCallback(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved) return JSON.parse(saved);
    } catch {}
    return null;
  }, []);

  const [roomOrder, setRoomOrder] = useState<string[] | null>(getInitialOrder);

  useEffect(() => {
    if (roomOrder) {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(roomOrder));
    }
  }, [roomOrder]);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 8 } })
  );

  const mainNav = [
    { id: 'messages', label: 'Chat', icon: MessageSquare },
    { id: 'analytics', label: 'Monitor', icon: BarChart3 },
    { id: 'settings', label: 'Settings', icon: Settings },
  ];

  const filteredRooms = rooms.filter(r => r.name.toLowerCase().includes(searchQuery.toLowerCase()));
  const filteredUsers = users.filter(u => 
    u.id !== currentUserId && 
    u.name.toLowerCase().includes(searchQuery.toLowerCase())
  );

  const onlineUsers = filteredUsers.filter(u => u.status === 'online');
  const offlineUsers = filteredUsers.filter(u => u.status !== 'online');

  const orderedRooms = useMemo(() => {
    if (!roomOrder || roomOrder.length === 0) return filteredRooms;
    const orderMap = new Map(roomOrder.map((id, idx) => [id, idx]));
    return [...filteredRooms].sort((a, b) => {
      const ai = orderMap.get(a.id);
      const bi = orderMap.get(b.id);
      if (ai !== undefined && bi !== undefined) return ai - bi;
      if (ai !== undefined) return -1;
      if (bi !== undefined) return 1;
      return 0;
    });
  }, [filteredRooms, roomOrder]);

  const handleDragEnd = useCallback((event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;

    const items = sidebarSection === 'rooms'
      ? orderedRooms.map(r => r.id)
      : [...onlineUsers, ...offlineUsers].map(u => u.id);

    const oldIndex = items.indexOf(active.id as string);
    const newIndex = items.indexOf(over.id as string);

    if (oldIndex === -1 || newIndex === -1) return;

    const newItems = [...items];
    newItems.splice(oldIndex, 1);
    newItems.splice(newIndex, 0, active.id as string);
    setRoomOrder(newItems);
  }, [sidebarSection, orderedRooms, onlineUsers, offlineUsers]);

  const SortableItem = ({ id, children }: { id: string; children: React.ReactNode }) => {
    const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id });
    const style = {
      transform: CSS.Transform.toString(transform),
      transition,
      opacity: isDragging ? 0.4 : 1,
      position: 'relative' as const,
      zIndex: isDragging ? 10 : 1,
    };
    return (
      <div ref={setNodeRef} style={style} {...attributes} {...listeners} className="group/sortable">
        {children}
      </div>
    );
  };

  const roomIds = orderedRooms.map(r => r.id);
  const contactIds = [...onlineUsers, ...offlineUsers].map(u => u.id);

  return (
    <div className="flex h-full flex-col bg-card border-r border-border relative overflow-hidden font-mono">
      {/* App Branding */}
      <div className="p-5 border-b border-border bg-muted/10 group cursor-pointer" onClick={() => onSelectNav?.('messages')}>
        <div className="flex items-center gap-3">
          <div className="h-10 w-10 border border-primary flex items-center justify-center text-primary group-hover:bg-primary/10 transition-colors">
             <Terminal size={20} />
          </div>
          <div>
             <h2 className="text-xs font-bold uppercase tracking-[0.2em] leading-none">LiveAt</h2>
             <p className="text-[9px] text-muted-foreground uppercase tracking-widest mt-1.5 flex items-center gap-2">
               <span className="h-1.5 w-1.5 rounded-full status-online connection-pulse" /> 
               <span>{onlineCount} online</span>
             </p>
          </div>
        </div>
      </div>

      {/* Search */}
      <div className="px-4 pt-4 pb-2">
        <div className="relative group">
          <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3 w-3 text-muted-foreground group-focus-within:text-primary transition-colors" />
          <input 
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search..."
            className="w-full bg-muted/20 border border-border focus:border-primary/50 h-8 pl-8 pr-3 text-[10px] uppercase tracking-widest outline-none transition-all text-foreground placeholder:text-muted-foreground/40"
          />
        </div>
      </div>

      {/* Primary Navigation */}
      <nav className="flex-1 overflow-y-auto px-3 py-3 space-y-1 scrollbar-hide">
        <div className="text-[9px] uppercase tracking-[0.3em] text-muted-foreground px-2 mb-3 opacity-50">Navigation</div>
        {mainNav.map((item) => (
          <button
            key={item.id}
            onClick={() => {
               setActiveNav(item.id);
               onSelectNav?.(item.id);
               if (item.id === 'settings') onOpenProfile();
            }}
            className={cn(
              "w-full flex items-center gap-3 px-3 py-2 text-[10px] uppercase tracking-widest transition-all border",
              activeNav === item.id 
                ? "bg-primary text-primary-foreground border-primary" 
                : "text-muted-foreground border-transparent hover:border-border hover:bg-muted/30"
            )}
          >
            <item.icon size={14} className={cn(activeNav === item.id ? "text-primary-foreground" : "text-muted-foreground")} />
            <span className="flex-1 text-left">{item.label}</span>
            {activeNav === item.id && <ChevronRight size={10} />}
          </button>
        ))}
        
        {/* Pinned Conversations */}
        {pinnedConversations.size > 0 && (
          <div className="pt-4 pb-2">
            <div className="text-[8px] uppercase tracking-[0.3em] text-muted-foreground px-2 mb-2 opacity-50 flex items-center gap-1">
              <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><line x1="12" x2="12" y1="17" y2="22" /><path d="M5 17h14v-1.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V6h1a2 2 0 0 0 0-4H8a2 2 0 0 0 0 4h1v4.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24Z" /></svg>
              Pinned
            </div>
            {rooms.filter(r => pinnedConversations.has(r.id)).map(room => (
              <button 
                key={room.id} 
                className="w-full flex items-center gap-3 px-3 py-2 text-[10px] uppercase tracking-widest transition-all border border-primary/20 bg-primary/5 text-primary hover:bg-primary/10"
                onClick={() => onSelectRoom(room.id)}
              >
                 <Hash size={12} className="text-primary" />
                 <span className="flex-1 text-left truncate">{room.name}</span>
                 <button
                   onClick={(e) => { e.stopPropagation(); onPinConversation?.(room.id, room.name); }}
                   className="text-muted-foreground hover:text-primary"
                 >
                   <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><line x1="18" x2="18" y1="2" y2="9" /><path d="M2 3h20" /><path d="M21 3v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V3" /><path d="M7 21h10" /><path d="M10 21V3" /><path d="M14 21V3" /></svg>
                 </button>
              </button>
            ))}
            <div className="h-px bg-border/30 mt-2" />
          </div>
        )}
        
        {/* Section Toggle: Rooms / Contacts */}
        <div className="pt-6">
          <div className="flex items-center gap-1 mb-3 border border-border bg-muted/10">
            <button 
              onClick={() => setSidebarSection('rooms')}
              className={cn(
                "flex-1 py-1.5 text-[9px] uppercase tracking-widest font-bold transition-all flex items-center justify-center gap-1.5",
                sidebarSection === 'rooms' ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground"
              )}
            >
              <Hash size={10} /> Rooms
            </button>
            <button 
              onClick={() => setSidebarSection('contacts')}
              className={cn(
                "flex-1 py-1.5 text-[9px] uppercase tracking-widest font-bold transition-all flex items-center justify-center gap-1.5",
                sidebarSection === 'contacts' ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground"
              )}
            >
              <Users size={10} /> Contacts
            </button>
            {sidebarSection === 'rooms' && (
              <button
                onClick={(e) => { e.stopPropagation(); onCreateRoom?.(); }}
                className="px-2 py-1.5 text-muted-foreground hover:text-foreground hover:bg-muted/20 transition-colors border-l border-border"
              >
                <Plus size={12} />
              </button>
            )}
          </div>
            
          <div className="space-y-0.5">
            {sidebarSection === 'rooms' ? (
              filteredRooms.length === 0 ? (
                <div className="py-6 text-center">
                  <p className="text-[9px] text-muted-foreground uppercase tracking-widest opacity-50">
                    {searchQuery ? 'No rooms found' : 'No rooms yet'}
                  </p>
                </div>
              ) : (
                <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd} modifiers={[restrictToVerticalAxis]}>
                  <SortableContext items={roomIds} strategy={verticalListSortingStrategy}>
                    {orderedRooms.map(room => {
                      const unread = roomUnreadCounts[room.id] || 0;
                      return (
                        <SortableItem key={room.id} id={room.id}>
                          <button 
                            className={cn(
                              "w-full flex items-center gap-3 px-3 py-2.5 text-[10px] uppercase tracking-widest transition-all border",
                              currentRoomId === room.id && !activeChatUserId
                                ? "bg-muted/50 border-primary/30 text-foreground" 
                                : "text-muted-foreground border-transparent hover:bg-muted/20"
                            )}
                            onClick={() => onSelectRoom(room.id)}
                          >
                             <GripVertical size={10} className="text-muted-foreground/30 group-hover/sortable:text-muted-foreground/60 transition-colors shrink-0" />
                             <Hash size={12} className={cn(currentRoomId === room.id && !activeChatUserId ? "text-primary" : "text-muted-foreground opacity-50")} />
                             <span className="flex-1 text-left truncate">{room.name}</span>
                             {unread > 0 && (
                               <span className="flex items-center gap-1">
                                 <Circle size={8} className="fill-primary text-primary" />
                                 <span className="text-[8px] text-primary font-bold">{unread}</span>
                               </span>
                             )}
                             {currentRoomId === room.id && !activeChatUserId && <div className="h-1.5 w-1.5 bg-primary rounded-full shadow-[0_0_5px_hsl(var(--primary))]" />}
                          </button>
                        </SortableItem>
                      );
                    })}
                  </SortableContext>
                </DndContext>
              )
            ) : (
              filteredUsers.length === 0 ? (
                <div className="py-6 text-center">
                  <p className="text-[9px] text-muted-foreground uppercase tracking-widest opacity-50">
                    {searchQuery ? 'No contacts found' : 'No contacts yet'}
                  </p>
                </div>
              ) : (
                <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd} modifiers={[restrictToVerticalAxis]}>
                  <SortableContext items={contactIds} strategy={verticalListSortingStrategy}>
                    {onlineUsers.map(user => (
                      <SortableItem key={user.id} id={user.id}>
                        <button 
                          className={cn(
                            "w-full flex items-center gap-3 px-3 py-2.5 text-[10px] uppercase tracking-widest transition-all border",
                            activeChatUserId === user.id 
                              ? "bg-muted/50 border-primary/30 text-foreground" 
                              : "text-muted-foreground border-transparent hover:bg-muted/20"
                          )}
                          onClick={() => onSelectUser(user.id)}
                        >
                           <GripVertical size={10} className="text-muted-foreground/30 group-hover/sortable:text-muted-foreground/60 transition-colors shrink-0" />
                           <div
                             className="relative shrink-0 cursor-pointer"
                             onClick={(e) => { e.stopPropagation(); onStatusClick?.(user.id); }}
                           >
                               <div className={cn(
                                 "h-7 w-7 rounded-full overflow-hidden",
                                 "border-2",
                                 statusUsers.includes(user.id) ? "border-primary" : "border-border"
                               )}>
                                 <Avatar className="h-full w-full rounded-none">
                                   <AvatarImage src={user.avatar} className="object-cover" />
                                   <AvatarFallback className="text-[8px] bg-muted rounded-none">{user.name ? user.name[0] : 'U'}</AvatarFallback>
                                 </Avatar>
                               </div>
                               <span className={cn(
                                 "absolute -bottom-0.5 -right-0.5 h-2 w-2 rounded-full border-2 border-card",
                                 user.status === 'online' ? "status-online" : user.status === 'away' ? "status-away" : "status-offline"
                               )} />
                            </div>
                            <div className="flex-1 min-w-0 text-left">
                              <span className="block truncate">{user.name}</span>
                              {typingUsers.includes(user.id) ? (
                                <span className="flex items-center gap-1 mt-0.5">
                                  <span className="text-[8px] text-primary italic normal-case tracking-normal">typing</span>
                                  <span className="typing-dot" />
                                  <span className="typing-dot" />
                                  <span className="typing-dot" />
                                </span>
                              ) : user.lastMessage ? (
                                <span className="block text-[8px] text-muted-foreground truncate mt-0.5 normal-case tracking-normal">{user.lastMessage}</span>
                              ) : null}
                            </div>
                            {!typingUsers.includes(user.id) && user.lastMessageTime ? (
                              <span className="flex items-center gap-1 shrink-0">
                                <Clock size={8} className="text-muted-foreground/50" />
                                <span className="text-[7px] text-muted-foreground uppercase tracking-widest opacity-50">{getRelativeTime(user.lastMessageTime)}</span>
                              </span>
                            ) : user.status === 'online' && !typingUsers.includes(user.id) ? (
                              <span className="text-[7px] text-muted-foreground uppercase tracking-widest opacity-50">Online</span>
                            ) : null}
                        </button>
                      </SortableItem>
                    ))}
                    {onlineUsers.length > 0 && offlineUsers.length > 0 && (
                      <div className="flex items-center gap-2 px-3 py-1">
                        <div className="flex-1 h-px bg-border/50" />
                        <span className="text-[7px] uppercase tracking-widest text-muted-foreground/40 shrink-0">Offline</span>
                        <div className="flex-1 h-px bg-border/50" />
                      </div>
                    )}
                    {offlineUsers.map(user => (
                      <SortableItem key={user.id} id={user.id}>
                        <button 
                          className={cn(
                            "w-full flex items-center gap-3 px-3 py-2.5 text-[10px] uppercase tracking-widest transition-all border",
                            activeChatUserId === user.id 
                              ? "bg-muted/50 border-primary/30 text-foreground" 
                              : "text-muted-foreground border-transparent hover:bg-muted/20"
                          )}
                          onClick={() => onSelectUser(user.id)}
                        >
                           <GripVertical size={10} className="text-muted-foreground/30 group-hover/sortable:text-muted-foreground/60 transition-colors shrink-0" />
                           <div
                             className="relative shrink-0 cursor-pointer"
                             onClick={(e) => { e.stopPropagation(); onStatusClick?.(user.id); }}
                           >
                               <div className={cn(
                                 "h-7 w-7 rounded-full overflow-hidden",
                                 "border-2",
                                 statusUsers.includes(user.id) ? "border-primary" : "border-border"
                               )}>
                                 <Avatar className="h-full w-full rounded-none">
                                   <AvatarImage src={user.avatar} className="object-cover" />
                                   <AvatarFallback className="text-[8px] bg-muted rounded-none">{user.name ? user.name[0] : 'U'}</AvatarFallback>
                                 </Avatar>
                               </div>
                               <span className={cn(
                                 "absolute -bottom-0.5 -right-0.5 h-2 w-2 rounded-full border-2 border-card",
                                 user.status === 'online' ? "status-online" : user.status === 'away' ? "status-away" : "status-offline"
                               )} />
                            </div>
                            <div className="flex-1 min-w-0 text-left">
                              <span className="block truncate">{user.name}</span>
                              {typingUsers.includes(user.id) ? (
                                <span className="flex items-center gap-1 mt-0.5">
                                  <span className="text-[8px] text-primary italic normal-case tracking-normal">typing</span>
                                  <span className="typing-dot" />
                                  <span className="typing-dot" />
                                  <span className="typing-dot" />
                                </span>
                              ) : user.lastMessage ? (
                                <span className="block text-[8px] text-muted-foreground truncate mt-0.5 normal-case tracking-normal">{user.lastMessage}</span>
                              ) : null}
                            </div>
                            {!typingUsers.includes(user.id) && user.lastMessageTime ? (
                              <span className="flex items-center gap-1 shrink-0">
                                <Clock size={8} className="text-muted-foreground/50" />
                                <span className="text-[7px] text-muted-foreground uppercase tracking-widest opacity-50">{getRelativeTime(user.lastMessageTime)}</span>
                              </span>
                            ) : user.status === 'online' && !typingUsers.includes(user.id) ? (
                              <span className="text-[7px] text-muted-foreground uppercase tracking-widest opacity-50">Online</span>
                            ) : null}
                        </button>
                      </SortableItem>
                    ))}
                  </SortableContext>
                </DndContext>
              )
            )}
          </div>
        </div>
      </nav>

      {/* Current User Status */}
      <div className="p-3 bg-muted/20 border-t border-border mt-auto">
         <div 
           className="flex items-center gap-3 p-2.5 border border-border bg-background hover:border-primary/50 transition-all cursor-pointer group"
           onClick={onOpenProfile}
         >
           <Avatar className="relative h-8 w-8 border border-border rounded-none overflow-hidden shrink-0">
              <AvatarImage src={currentUserData?.avatar} />
              <AvatarFallback className="bg-primary text-primary-foreground font-bold rounded-none">{currentUserData?.name ? currentUserData.name[0] : 'U'}</AvatarFallback>
              <span className={cn(
                "absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full border-2 border-background",
                currentUserStatus === 'online' ? "bg-green-500" : currentUserStatus === 'away' ? "bg-amber-500" : currentUserStatus === 'busy' ? "bg-red-500" : "bg-muted-foreground"
              )} />
           </Avatar>
          <div className="flex-1 min-w-0">
              <p className="text-[10px] font-bold text-foreground truncate uppercase tracking-widest">{currentUserData?.name || 'You'}</p>
              <p className="text-[8px] text-primary uppercase tracking-[0.2em] mt-0.5 flex items-center gap-1">
                {currentUserStatusText ? (
                  <span className="normal-case tracking-normal truncate max-w-[120px]">{currentUserStatusText}</span>
                ) : (
                  <>{currentUserStatus === 'online' ? 'Online' : currentUserStatus === 'away' ? 'Away' : currentUserStatus === 'busy' ? 'Busy' : 'Offline'}</>
                )}
              </p>
            </div>
            {onLanguageSelect && (
              <button
                onClick={(e) => { e.stopPropagation(); onLanguageSelect(); }}
                className="h-6 w-6 flex items-center justify-center text-muted-foreground hover:text-primary border border-transparent hover:border-border transition-all shrink-0"
                title="Language"
              >
                <Languages size={10} />
              </button>
            )}
            {onSetStatus && (
             <button
               onClick={(e) => { e.stopPropagation(); onSetStatus(); }}
               className="h-6 w-6 flex items-center justify-center text-muted-foreground hover:text-primary border border-transparent hover:border-border transition-all shrink-0"
               title="Set status"
             >
               <Activity size={10} />
             </button>
           )}
         </div>
      </div>
    </div>
  );
};
