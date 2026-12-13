import { createClient } from '@supabase/supabase-js';
import { validateEnv } from '../config';

// Validate configuration before creating any clients.
validateEnv();

console.log('Initializing Supabase with URL:', process.env.SUPABASE_URL);
console.log('Publishable Key:', process.env.SUPABASE_PUBLISHABLE_KEY ? 'Present' : 'Missing');
console.log('Secret Key:', process.env.SUPABASE_SECRET_KEY ? 'Present' : 'Missing');

// Client for Supabase Auth (publishable key).
export const supabaseAuth = createClient(
  process.env.SUPABASE_URL!,
  process.env.SUPABASE_PUBLISHABLE_KEY!
);

// Privileged client for database/storage access (service-role key).
export const supabase = createClient(
  process.env.SUPABASE_URL!,
  process.env.SUPABASE_SECRET_KEY!
);
