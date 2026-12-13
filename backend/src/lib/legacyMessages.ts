import CryptoJS from 'crypto-js';
import { supabase } from './supabase';

// Messages created before the client-side AES layer was removed are stored as
// CryptoJS ciphertext. The server decrypts them on read and rewrites the row as
// plaintext. Remove this fallback once the migration has run.
const LEGACY_MESSAGE_KEY =
  process.env.LEGACY_MESSAGE_KEY || 'Concierge-Core-Secure-V1-Protocol-Key-7749';

export function decryptLegacyContent(content: string): string {
  if (!content || !content.startsWith('U2FsdGVkX1')) return content;
  try {
    const text = CryptoJS.AES.decrypt(content, LEGACY_MESSAGE_KEY).toString(CryptoJS.enc.Utf8);
    return text || content;
  } catch {
    return content;
  }
}

export function migrateLegacyMessages(rows: any[]) {
  rows
    .filter((row) => typeof row.content === 'string' && row.content.startsWith('U2FsdGVkX1'))
    .forEach((row) => {
      const plain = decryptLegacyContent(row.content);
      if (plain === row.content) return;
      (async () => {
        const { error } = await supabase
          .from('messages')
          .update({ content: plain })
          .eq('id', row.id);
        if (error) console.warn('Legacy message migration failed for', row.id, error.message);
      })();
    });
}
