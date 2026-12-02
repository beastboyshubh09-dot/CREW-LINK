import { supabase, isSupabaseConfigured, supabaseConfigurationError } from '../lib/supabase';
import { createSupabaseAuth } from './supabaseAuth';

let supabaseAuth;
function getSupabaseAuth() {
  if (!isSupabaseConfigured || !supabase) throw new Error(supabaseConfigurationError);
  supabaseAuth ||= createSupabaseAuth(supabase);
  return supabaseAuth;
}

export const authApi = {
  getConfigurationError() {
    return supabaseConfigurationError;
  },
  onAuthStateChange(callback) {
    if (!isSupabaseConfigured) return () => {};
    return getSupabaseAuth().onAuthStateChange(callback);
  },
  async getSession() {
    return getSupabaseAuth().restore();
  },

  async login(credentials) {
    return getSupabaseAuth().login(credentials);
  },

  async register(form) {
    return getSupabaseAuth().register(form);
  },

  async logout() {
    return getSupabaseAuth().signOut();
  }
};
