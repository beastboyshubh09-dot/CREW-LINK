import { createClient } from '@supabase/supabase-js';
import { getSupabaseConfigError } from '../api/authConfig.js';

const env = import.meta.env || {};
const supabaseUrl = env.VITE_SUPABASE_URL || '';
const supabaseAnonKey = env.VITE_SUPABASE_ANON_KEY || '';

export const supabaseConfigurationError = getSupabaseConfigError(env);
export const isSupabaseConfigured = !supabaseConfigurationError;

export const supabase = isSupabaseConfigured
  ? createClient(supabaseUrl, supabaseAnonKey, {
      auth: {
        autoRefreshToken: true,
        persistSession: true,
        detectSessionInUrl: true
      },
      realtime: {
        params: {
          eventsPerSecond: 10
        }
      }
    })
  : null;

export function getSupabaseClient() {
  if (!supabase) throw new Error(supabaseConfigurationError);
  return supabase;
}
