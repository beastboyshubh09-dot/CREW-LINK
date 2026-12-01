import { createContext, useContext, useEffect, useReducer } from 'react';
import { authApi } from '../api/auth';
import { AUTH_PROVIDER } from '../api/client';
import { getAuthErrorMessage } from '../api/supabaseAuth';
import { workersApi } from '../api/workers';

const AuthContext = createContext(null);
const initialState = { user: null, accessToken: null, loading: true, authError: null };

function reducer(state, action) {
  switch (action.type) {
    case 'RESTORE': return { ...state, ...action.payload, loading: false, authError: action.payload.authError || null };
    case 'LOGIN': return { user: action.payload.user, accessToken: action.payload.access, loading: false, authError: null };
    case 'TOKEN_REFRESHED': return { ...state, accessToken: action.access };
    case 'LOGOUT': return { user: null, accessToken: null, loading: false, authError: null };
    default: return state;
  }
}

export function AuthProvider({ children }) {
  const [state, dispatch] = useReducer(reducer, initialState);

  useEffect(() => {
    let active = true;
    const restoreSession = () => {
      authApi.restore().then((result) => {
        if (!active) return;
        if (result?.user && result.access) {
          localStorage.setItem('crewlink_user', JSON.stringify(result.user));
          localStorage.setItem('crewlink_access', result.access);
          if (AUTH_PROVIDER === 'django' && result.refresh) localStorage.setItem('crewlink_refresh', result.refresh);
          else localStorage.removeItem('crewlink_refresh');
          dispatch({ type: 'RESTORE', payload: { user: result.user, accessToken: result.access } });
        } else {
          dispatch({ type: 'RESTORE', payload: {} });
        }
      }).catch((error) => {
        if (!active) return;
        if (import.meta.env.DEV) console.error('[auth] session restore failed', { code: error.code || 'unknown' });
        dispatch({ type: 'RESTORE', payload: { authError: getAuthErrorMessage(error) } });
      });
    };
    const unsubscribe = authApi.onAuthStateChange((event, session) => {
      if (!active) return;
      if (event === 'SIGNED_OUT') {
        ['crewlink_user', 'crewlink_access', 'crewlink_refresh'].forEach((key) => localStorage.removeItem(key));
        dispatch({ type: 'LOGOUT' });
      } else if (event === 'TOKEN_REFRESHED' && session?.access_token) {
        localStorage.setItem('crewlink_access', session.access_token);
        dispatch({ type: 'TOKEN_REFRESHED', access: session.access_token });
      } else if (event === 'SIGNED_IN') {
        setTimeout(restoreSession, 0);
      }
    });
    restoreSession();

    const expireSession = () => {
      ['crewlink_user', 'crewlink_access', 'crewlink_refresh'].forEach((key) => localStorage.removeItem(key));
      dispatch({ type: 'LOGOUT' });
    };
    window.addEventListener('crewlink:session-expired', expireSession);
    return () => {
      active = false;
      unsubscribe();
      window.removeEventListener('crewlink:session-expired', expireSession);
    };
  }, []);

  const login = async (credentials) => {
    let result;
    try {
      result = await authApi.login(credentials);
    } catch (error) {
      if (import.meta.env.DEV) console.error('[auth] login failed', { code: error.code || 'unknown' });
      throw error;
    }
    localStorage.setItem('crewlink_user', JSON.stringify(result.user));
    localStorage.setItem('crewlink_access', result.access);
    if (AUTH_PROVIDER === 'django' && result.refresh) localStorage.setItem('crewlink_refresh', result.refresh);
    else localStorage.removeItem('crewlink_refresh');
    dispatch({ type: 'LOGIN', payload: result });
    return result.user;
  };

  const register = async (form) => {
    let result;
    try {
      result = await authApi.register(form);
    } catch (error) {
      if (import.meta.env.DEV) console.error('[auth] registration failed', { code: error.code || 'unknown' });
      throw error;
    }
    if (result.requiresEmailConfirmation) {
      ['crewlink_user', 'crewlink_access', 'crewlink_refresh'].forEach((key) => localStorage.removeItem(key));
      dispatch({ type: 'LOGOUT' });
      return result;
    }
    localStorage.setItem('crewlink_user', JSON.stringify(result.user));
    localStorage.setItem('crewlink_access', result.access);
    if (AUTH_PROVIDER === 'django' && result.refresh) localStorage.setItem('crewlink_refresh', result.refresh);
    else localStorage.removeItem('crewlink_refresh');
    dispatch({ type: 'LOGIN', payload: result });
    return result;
  };

  const logout = async () => {
    let locationStopError = null;
    let signOutError = null;
    if (state.user?.role === 'worker') {
      try {
        await workersApi.setAvailability(false);
      } catch (error) {
        locationStopError = error;
      }
    }
    try {
      signOutError = await authApi.logout();
    } catch (error) {
      signOutError = error;
    }
    ['crewlink_user', 'crewlink_access', 'crewlink_refresh'].forEach((key) => localStorage.removeItem(key));
    dispatch({ type: 'LOGOUT' });
    return { locationStopError, signOutError };
  };

  return <AuthContext.Provider value={{ ...state, login, register, logout }}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth must be used within AuthProvider');
  return context;
}