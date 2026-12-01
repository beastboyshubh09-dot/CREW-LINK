const authProviders = ['supabase', 'django', 'mock'];

export function isMockMode(env) {
  return env.DEV === true && env.VITE_USE_MOCK === 'true' && !env.VITE_AUTH_PROVIDER;
}

export function resolveAuthProvider(env) {
  if (isMockMode(env)) return 'mock';

  const provider = env.VITE_AUTH_PROVIDER || 'supabase';
  if (!authProviders.includes(provider)) {
    throw new Error(`Unsupported VITE_AUTH_PROVIDER: ${provider}`);
  }
  if (provider === 'mock' && env.PROD === true) {
    throw new Error('Mock authentication is disabled in production.');
  }
  return provider;
}

export function getSupabaseConfigError(env) {
  if (!env.VITE_SUPABASE_URL || !env.VITE_SUPABASE_ANON_KEY) {
    return 'Supabase is not configured. Set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY, then redeploy.';
  }
  return '';
}
