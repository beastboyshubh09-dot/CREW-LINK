import { createContext, useContext, useEffect, useReducer } from 'react';
import { authApi } from '../api/auth';
import { getAuthErrorMessage } from '../api/supabaseAuth';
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
    if (typeof localStorage !== 'undefined') {
      ['crewlink_user', 'crewlink_access', 'crewlink_refresh'].forEach((key) => localStorage.removeItem(key));
    }
    const clearSession = () => {
      dispatch({ type: 'LOGOUT' });
    };
    const restoreSession = () => {
      authApi.getSession().then((session) => {
        if (!active) return;
        if (!session?.user || !session.access) {
          clearSession();
          return;
        }
        dispatch({ type: 'RESTORE', payload: { user: session.user, accessToken: session.access } });
      }).catch((error) => {
        if (!active) return;
        if (import.meta.env.DEV) console.error('[auth] session restore failed', { code: error.code || 'unknown' });
        dispatch({ type: 'RESTORE', payload: { authError: getAuthErrorMessage(error) } });
      });
    };
    const unsubscribe = authApi.onAuthStateChange((event, session) => {
      if (!active) return;
      if (event === 'SIGNED_OUT') {
        clearSession();
      } else if (event === 'TOKEN_REFRESHED' && session?.access_token) {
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
    dispatch({ type: 'LOGIN', payload: result });
    return result.user;
  };

  const register = async (form) => {
    const result = await authApi.register(form);
    if (result.requiresEmailConfirmation) {
      dispatch({ type: 'LOGOUT' });
      return result;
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
