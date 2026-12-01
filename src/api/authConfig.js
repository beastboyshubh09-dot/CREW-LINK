export function isMockMode(env) {
  return env.DEV === true && env.VITE_USE_MOCK === 'true';
}

export function getSupabaseConfigError(env) {
  if (!env.VITE_SUPABASE_URL || !env.VITE_SUPABASE_ANON_KEY) {
    return 'Supabase is not configured. Set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY, then redeploy.';
  }
  try {
    const url = new URL(env.VITE_SUPABASE_URL);
    const localDevelopmentUrl = env.DEV === true && ['localhost', '127.0.0.1'].includes(url.hostname);
    if (url.protocol !== 'https:' && !localDevelopmentUrl) {
      return 'VITE_SUPABASE_URL must be the HTTPS URL for your Supabase project.';
    }
  } catch {
    return 'VITE_SUPABASE_URL must be the HTTPS URL for your Supabase project.';
  }
  if (env.VITE_SUPABASE_URL.includes('your-project') || env.VITE_SUPABASE_ANON_KEY.includes('your-anon-key')) {
    return 'Replace the Supabase placeholder values with this project’s URL and public anon key.';
  }
  return '';
}
