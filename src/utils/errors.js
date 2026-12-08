const REDACTED_KEYS = ['password', 'token', 'secret', 'key', 'authorization', 'cookie', 'email', 'phone'];

function sanitizeForDevLog(error) {
  if (!error || typeof error !== 'object') return { message: String(error || 'Unknown error') };
  const safe = {};
  for (const field of ['code', 'status', 'statusCode', 'hint', 'details']) {
    if (error[field] !== undefined && error[field] !== null) {
      safe[field] = String(error[field]);
    }
  }
  const rawMessage = String(error.message || '');
  const hasSensitive = REDACTED_KEYS.some((term) => rawMessage.toLowerCase().includes(`${term}=`) || rawMessage.toLowerCase().includes(`${term}":`));
  safe.message = hasSensitive ? '[redacted sensitive message]' : rawMessage;
  return safe;
}

export function logDevError(context, error) {
  if (typeof import.meta !== 'undefined' && import.meta.env?.DEV) {
    console.error(`[crewlink:${context}]`, sanitizeForDevLog(error));
  }
}

export function formatApiError(error, fallback = 'Something went wrong. Please try again.') {
  if (!error) return fallback;
  const code = String(error.code || '');
  const message = String(error.message || '');
  const lower = message.toLowerCase();

  if (code === 'PGRST201') {
    return 'Unable to load related profile records due to an ambiguous database relationship.';
  }
  if (code === '42P17' || lower.includes('infinite recursion')) {
    return 'Database access policy recursion occurred. Apply the latest Supabase RLS migration and retry.';
  }
  if (code === '42501' || lower.includes('row-level security')) {
    return 'You do not have permission to complete this action with your current account.';
  }
  if (code === '23503') {
    if (lower.includes('jobs_customer_id_fkey')) {
      return 'Your customer profile is not initialized in the database yet. Sign out and sign back in, or apply the profile sync migration.';
    }
    return 'A required linked record (such as profile or category) could not be found.';
  }
  if (code === '23505') {
    return 'A duplicate record already exists.';
  }
  if (code === '23514') {
    return 'Please check your input values (such as worker count, duration, or rating range) and try again.';
  }
  if (code === '22P02') {
    return 'One of the submitted values or identifiers has an invalid format.';
  }
  if (lower.includes('failed to fetch') || lower.includes('networkerror') || lower.includes('network request failed')) {
    return 'Network error: unable to reach CrewLink services. Check your connection and try again.';
  }
  if (message) return message;
  return fallback;
}
