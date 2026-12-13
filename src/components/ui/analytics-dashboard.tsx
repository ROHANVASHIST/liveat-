import React from 'react';
import {
  MessageSquare,
  Users,
  Activity,
  Database,
  Terminal,
  Shield,
  Cpu,
} from 'lucide-react';
import { Avatar, AvatarFallback, AvatarImage } from './avatar';
import { cn } from '@/lib/utils';

export const AnalyticsDashboard: React.FC<{ data?: any, messagesCount?: number, activeUsers?: number, users?: any[] }> = ({ data, messagesCount = 0, activeUsers = 0, users = [] }) => {
  const stats = [
    { label: 'Live_Messages', value: messagesCount.toLocaleString(), color: 'text-primary', icon: MessageSquare },
    { label: 'Active_Nodes', value: `${activeUsers}`, color: 'text-green-500', icon: Activity },
    { label: 'Registered_Operators', value: `${users.length}`, color: 'text-primary/70', icon: Users },
    { label: 'Stored_Messages', value: data?.totalChats != null ? Number(data.totalChats).toLocaleString() : '--', color: 'text-primary', icon: Database },
  ];

  const agents = users.map(u => ({
     name: u.name,
     avatar: u.avatar,
     status: u.status === 'online' ? 'Active' : 'Offline',
     id: u.id?.toString().substring(0, 8) || 'UNKNOWN',
  }));

  return (
    <div className="flex flex-col h-full bg-background font-mono text-foreground overflow-hidden">
      {/* Header - Technical Control */}
      <header className="p-6 border-b border-border bg-muted/10 flex items-center justify-between">
        <div className="flex items-center gap-3">
          <Terminal size={20} className="text-primary" />
          <h1 className="text-sm font-bold uppercase tracking-[0.3em]">System_Monitor::Analytics</h1>
        </div>
        <div className="flex items-center gap-2">
           <span className="text-[9px] text-muted-foreground uppercase tracking-widest font-bold">Encrypted Connection</span>
           <Shield size={12} className="text-primary" />
        </div>
      </header>

      <main className="flex-1 overflow-y-auto p-6 space-y-6 scrollbar-hide">
        {/* Real-time Matrix Stats */}
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
          {stats.map((stat, i) => (
             <div key={i} className="tech-card p-4 flex flex-col justify-between border-primary/10 hover:border-primary/30 transition-all group">
                <div className="flex justify-between items-start mb-4">
                   <div className="h-10 w-10 border border-border flex items-center justify-center text-muted-foreground group-hover:text-primary transition-colors">
                      <stat.icon size={18} />
                   </div>
                </div>
                <div>
                   <p className="text-[9px] font-bold text-muted-foreground uppercase tracking-[0.2em] mb-1 opacity-60">{stat.label}</p>
                   <h3 className="text-xl font-bold tracking-tighter">{stat.value}</h3>
                </div>
             </div>
          ))}
        </div>

        {/* Network Pulse (Chart) */}
        <div className="tech-card p-6 overflow-hidden border-primary/10">
           <div className="flex items-center justify-between mb-8">
              <div>
                 <h3 className="text-xs font-bold uppercase tracking-widest">Network_Throughput::Matrix</h3>
                 <p className="text-[9px] text-muted-foreground uppercase tracking-widest mt-1 opacity-50">Packet density over time-series data</p>
              </div>
           </div>

           <div className="h-48 w-full flex items-center justify-center relative overflow-hidden">
              <div className="absolute inset-0 grid grid-cols-12 grid-rows-4 opacity-10 pointer-events-none">
                 {Array.from({length: 48}).map((_, i) => (
                    <div key={i} className="border-[0.5px] border-primary/20" />
                 ))}
              </div>
              <p className="relative text-[9px] uppercase tracking-[0.3em] text-muted-foreground opacity-50">
                 No time-series data available
              </p>
           </div>
        </div>

        {/* Node Performance Matrix (Table) */}
        <div className="space-y-4">
           <div className="px-1">
              <h3 className="text-xs font-bold uppercase tracking-widest">Operator_Node::Sync_Index</h3>
              <p className="text-[9px] text-muted-foreground uppercase tracking-widest mt-1 opacity-50">Active synchronization status for all assigned operators</p>
           </div>

           <div className="tech-card overflow-hidden border-primary/10">
              <table className="w-full text-left border-collapse">
                 <thead>
                    <tr className="bg-muted/20 border-b border-border">
                       <th className="px-6 py-3 text-[9px] font-bold text-muted-foreground uppercase tracking-[0.2em]">Node Identity</th>
                       <th className="px-6 py-3 text-[9px] font-bold text-muted-foreground uppercase tracking-[0.2em]">Status</th>
                       <th className="px-6 py-3 text-[9px] font-bold text-muted-foreground uppercase tracking-[0.2em]">Node ID</th>
                    </tr>
                 </thead>
                 <tbody className="divide-y divide-border">
                    {agents.length === 0 && (
                       <tr>
                          <td colSpan={3} className="px-6 py-8 text-center text-[9px] uppercase tracking-widest text-muted-foreground opacity-50">
                             No operators registered
                          </td>
                       </tr>
                    )}
                    {agents.map((agent, i) => (
                       <tr key={i} className="hover:bg-muted/10 transition-colors group">
                          <td className="px-6 py-4">
                             <div className="flex items-center gap-3">
                                <Avatar className="h-7 w-7 border rounded-none border-border group-hover:border-primary/50 transition-colors overflow-hidden">
                                   <AvatarImage src={agent.avatar} className="grayscale" />
                                   <AvatarFallback className="text-[8px] rounded-none flex items-center justify-center h-full w-full">{agent.name ? agent.name[0] : 'U'}</AvatarFallback>
                                </Avatar>
                                <span className="text-[10px] font-bold uppercase tracking-widest text-foreground/80">{agent.name}</span>
                             </div>
                          </td>
                          <td className="px-6 py-4">
                             <div className="flex items-center gap-2">
                                <span className={cn(
                                   "h-1.5 w-1.5 rounded-full",
                                   agent.status === 'Active' ? "bg-primary animate-tech-pulse" : "bg-muted-foreground opacity-30"
                                )} />
                                <span className="text-[9px] uppercase tracking-widest font-bold opacity-60">{agent.status}</span>
                             </div>
                          </td>
                          <td className="px-6 py-4 text-[10px] text-muted-foreground font-mono">{agent.id}</td>
                       </tr>
                    ))}
                 </tbody>
              </table>
           </div>
        </div>
      </main>
    </div>
  );
};
