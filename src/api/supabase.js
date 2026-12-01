import { createClient } from '@supabase/supabase-js';
import { getSupabaseConfigError } from './authConfig';

let client;

export function getSupabaseClient() {
  const env = import.meta.env;
  const configurationError = getSupabaseConfigError(env);
  if (configurationError) throw new Error(configurationError);

  if (!client) {
    client = createClient(env.VITE_SUPABASE_URL, env.VITE_SUPABASE_ANON_KEY, {
      auth: {
        autoRefreshToken: true,
        persistSession: true,
        detectSessionInUrl: true
      }
    });
  }
  return client;
}
