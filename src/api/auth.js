import { supabase, isSupabaseConfigured, supabaseConfigurationError } from '../lib/supabase';
import { demoUsers, demoWorkers } from './mockData';
import { USE_MOCK, wait } from './client';
import { createSupabaseAuth } from './supabaseAuth';

let supabaseAuth;
function getSupabaseAuth() {
  if (!isSupabaseConfigured || !supabase) throw new Error(supabaseConfigurationError);
  supabaseAuth ||= createSupabaseAuth(supabase);
  return supabaseAuth;
}

const demoAccounts = {
  requester: { id: 'u-101', name: 'Maya Patel', email: 'maya@example.com', role: 'requester', rating: 4.9 },
  customer: { id: 'u-101', name: 'Maya Patel', email: 'maya@example.com', role: 'requester', rating: 4.9 },
  worker: { id: 'u-202', name: 'Arjun Singh', email: 'arjun@example.com', role: 'worker', rating: 4.8, verification: 'approved' },
  admin: { id: 'u-001', name: 'CrewLink Admin', email: 'admin@example.com', role: 'admin' }
};

export const authApi = {
  getConfigurationError() {
    return USE_MOCK ? '' : supabaseConfigurationError;
  },
  onAuthStateChange(callback) {
    if (USE_MOCK || !isSupabaseConfigured) return () => {};
    return getSupabaseAuth().onAuthStateChange(callback);
  },
  async getSession() {
    if (!USE_MOCK) return getSupabaseAuth().restore();

    const savedUser = typeof localStorage !== 'undefined' ? localStorage.getItem('crewlink_user') : null;
    const savedToken = typeof localStorage !== 'undefined' ? localStorage.getItem('crewlink_access') : null;
    if (!savedUser || !savedToken) return null;
    try {
      return { user: JSON.parse(savedUser), access: savedToken };
    } catch (error) {
      ['crewlink_user', 'crewlink_access', 'crewlink_refresh'].forEach((key) => localStorage.removeItem(key));
      throw new Error('The saved account session is invalid. Sign in again.', { cause: error });
    }
  },

  async login(credentials) {
    const { email, password, role: selectedRole } = credentials;

    if (!USE_MOCK) return getSupabaseAuth().login(credentials);

    // Graceful offline fallback
    await wait(400);
    const registeredUser = demoUsers.find((item) => item.email.toLowerCase() === (email || '').toLowerCase());
    const roleKey = selectedRole || (registeredUser ? registeredUser.role : 'requester');
    const baseAccount = demoAccounts[roleKey] || demoAccounts.requester;

    const user = {
      ...baseAccount,
      email: email || baseAccount.email,
      name: registeredUser ? registeredUser.name : baseAccount.name,
      role: roleKey === 'customer' ? 'requester' : roleKey
    };

    return {
      user,
      access: `auth-token-${user.role}-${Date.now()}`,
      refresh: 'refresh-token'
    };
  },

  async register(form) {
    const { email, name, role, phone, skills } = form;
    if (!USE_MOCK) return getSupabaseAuth().register(form);

    // Graceful offline fallback
    await wait(600);
    const userRole = role === 'customer' ? 'requester' : role;
    const user = {
      id: `u-${Date.now()}`,
      name,
      email,
      role: userRole,
      verification: userRole === 'worker' ? 'pending' : undefined
    };

    demoUsers.unshift({
      id: user.id,
      name: user.name,
      email: user.email,
      role: userRole,
      status: userRole === 'worker' ? 'pending' : 'active',
      joined: new Date().toISOString().slice(0, 10)
    });

    if (userRole === 'worker') {
      demoWorkers.unshift({
        id: user.id,
        name: user.name,
        email: user.email,
        phone: phone || '+91 90000 00000',
        rating: 5.0,
        jobs: 0,
        status: 'pending',
        location: null,
        skills: skills || ['General Labor', 'Home Shifting']
      });
    }

    return {
      user,
      access: `auth-${user.role}-${Date.now()}`,
      refresh: 'refresh-token'
    };
  },

  async logout() {
    let signOutError = null;
    if (!USE_MOCK) signOutError = await getSupabaseAuth().signOut();
    if (typeof localStorage !== 'undefined') {
      ['crewlink_user', 'crewlink_access', 'crewlink_refresh'].forEach((key) => localStorage.removeItem(key));
    }
    return signOutError;
  }
};
