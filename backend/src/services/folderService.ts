import { createClient } from '@supabase/supabase-js';

const supabase = createClient(
  process.env.SUPABASE_URL!,
  process.env.SUPABASE_SECRET_KEY!
);

export class FolderService {
  async createFolder(userId: string, name: string, icon?: string, color?: string): Promise<any> {
    const { data, error } = await supabase.from('chat_folders').insert({
      user_id: userId, name, icon, color
    }).select().single();
    if (error) throw error;
    return data;
  }

  async getFolders(userId: string): Promise<any[]> {
    const { data } = await supabase.from('chat_folders').select('*').eq('user_id', userId).order('created_at');
    return data || [];
  }

  private async assertOwner(folderId: string, userId: string): Promise<void> {
    const { data } = await supabase
      .from('chat_folders')
      .select('id')
      .eq('id', folderId)
      .eq('user_id', userId)
      .maybeSingle();
    if (!data) throw new Error('NOT_FOUND');
  }

  async addRoomToFolder(folderId: string, roomId: string, userId: string): Promise<void> {
    await this.assertOwner(folderId, userId);
    await supabase.from('folder_rooms').insert({ folder_id: folderId, room_id: roomId });
  }

  async removeRoomFromFolder(folderId: string, roomId: string, userId: string): Promise<void> {
    await this.assertOwner(folderId, userId);
    await supabase.from('folder_rooms').delete().eq('folder_id', folderId).eq('room_id', roomId);
  }

  async getFolderRooms(folderId: string, userId: string): Promise<string[]> {
    await this.assertOwner(folderId, userId);
    const { data } = await supabase.from('folder_rooms').select('room_id').eq('folder_id', folderId);
    return data?.map((d: any) => d.room_id) || [];
  }

  async deleteFolder(folderId: string, userId: string): Promise<void> {
    await this.assertOwner(folderId, userId);
    await supabase.from('folder_rooms').delete().eq('folder_id', folderId);
    await supabase.from('chat_folders').delete().eq('id', folderId);
  }
}

export const folderService = new FolderService();