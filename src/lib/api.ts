import { createClient } from '@supabase/supabase-js';

export const API_BASE_URL = import.meta.env.VITE_BACKEND_URL
  ? (import.meta.env.VITE_BACKEND_URL.startsWith('http')
      ? import.meta.env.VITE_BACKEND_URL
      : `https://${import.meta.env.VITE_BACKEND_URL}`)
  : '';

export const supabase = createClient(
  import.meta.env.VITE_SUPABASE_URL,
  import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY
);
