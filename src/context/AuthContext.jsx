import { createContext, useContext, useEffect, useReducer } from 'react';
import { authApi } from '../api/auth';
import { getAuthErrorMessage } from '../api/supabaseAuth';
import { USE_MOCK } from '../api/client';
import { workersApi } from '../api/workers';

const AuthContext = createContext(null);
const initialState = { user: null, accessToken: null, loading: true, authError: null };

function reducer(state, action) {
  switch (action.type) {
    case 'RESTORE':
      return { ...state, ...action.payload, loading: false, authError: action.payload.authError || null };
    case 'LOGIN':
      return { user: action.payload.user, accessToken: action.payload.access, loading: false, authError: null };
    case 'TOKEN_REFRESHED':
      return { ...state, accessToken: action.access };
    case 'LOGOUT':
      return { user: null, accessToken: null, loading: false, authError: null };
    default:
      return state;
  }
}

export function AuthProvider({ children }) {
  const [state, dispatch] = useReducer(reducer, initialState);

  useEffect(() => {
    let active = true;
    const clearSession = () => {
      if (typeof localStorage !== 'undefined') {
        ['crewlink_user', 'crewlink_access', 'crewlink_refresh'].forEach((key) => localStorage.removeItem(key));
      }
      dispatch({ type: 'LOGOUT' });
    };
    const restoreSession = () => {
      authApi.getSession().then((session) => {
        if (!active) return;
        if (!session?.user || !session.access) {
          clearSession();
          return;
        }
        if (typeof localStorage !== 'undefined') {
          localStorage.setItem('crewlink_user', JSON.stringify(session.user));
          localStorage.setItem('crewlink_access', session.access);
          localStorage.removeItem('crewlink_refresh');
        }
        dispatch({ type: 'RESTORE', payload: { user: session.user, accessToken: session.access } });
      }).catch((error) => {
        if (!active) return;
        if (typeof localStorage !== 'undefined') {
          ['crewlink_user', 'crewlink_access', 'crewlink_refresh'].forEach((key) => localStorage.removeItem(key));
        }
        if (import.meta.env.DEV) console.error('[auth] session restore failed', { code: error.code || 'unknown' });
        dispatch({ type: 'RESTORE', payload: { authError: getAuthErrorMessage(error) } });
      });
    };
    const unsubscribe = authApi.onAuthStateChange((event, session) => {
      if (!active) return;
      if (event === 'SIGNED_OUT') {
        clearSession();
      } else if (event === 'TOKEN_REFRESHED' && session?.access_token) {
        if (typeof localStorage !== 'undefined') localStorage.setItem('crewlink_access', session.access_token);
        dispatch({ type: 'TOKEN_REFRESHED', access: session.access_token });
      } else if (event === 'SIGNED_IN') {
        setTimeout(restoreSession, 0);
      }
    });
    restoreSession();
    const expireSession = clearSession;
    window.addEventListener('crewlink:session-expired', expireSession);

    return () => {
      active = false;
      unsubscribe();
      window.removeEventListener('crewlink:session-expired', expireSession);
    };
  }, []);

  const login = async (credentials) => {
    const result = await authApi.login(credentials);
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem('crewlink_user', JSON.stringify(result.user));
      localStorage.setItem('crewlink_access', result.access);
      if (USE_MOCK && result.refresh) localStorage.setItem('crewlink_refresh', result.refresh);
      else localStorage.removeItem('crewlink_refresh');
    }
    dispatch({ type: 'LOGIN', payload: result });
    return result.user;
  };

  const register = async (form) => {
    const result = await authApi.register(form);
    if (result.requiresEmailConfirmation) {
      if (typeof localStorage !== 'undefined') {
        ['crewlink_user', 'crewlink_access', 'crewlink_refresh'].forEach((key) => localStorage.removeItem(key));
      }
      dispatch({ type: 'LOGOUT' });
      return result;
    }
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem('crewlink_user', JSON.stringify(result.user));
      localStorage.setItem('crewlink_access', result.access);
      if (USE_MOCK && result.refresh) localStorage.setItem('crewlink_refresh', result.refresh);
      else localStorage.removeItem('crewlink_refresh');
    }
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
    if (typeof localStorage !== 'undefined') {
      ['crewlink_user', 'crewlink_access', 'crewlink_refresh'].forEach((key) => localStorage.removeItem(key));
    }
    dispatch({ type: 'LOGOUT' });
    return { locationStopError, signOutError };
  };

  return (
    <AuthContext.Provider value={{ ...state, login, register, logout }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth must be used within AuthProvider');
  return context;
}
