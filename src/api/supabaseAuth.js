const roleToAppRole = { customer: 'requester', requester: 'requester', worker: 'worker', admin: 'admin' };

function validateCredentials(email, password) {
  if (!email?.trim()) throw new Error('Enter your email address.');
  if (!password) throw new Error('Enter your password.');
}

function normalizeRole(role) {
  if (!roleToAppRole[role]) {
    throw new Error('Your account has an invalid role. Contact CrewLink support.');
  }
  return roleToAppRole[role];
}

export function createSupabaseAuth(client) {
  async function getProfile(authUser) {
    const { data, error } = await client
      .from('profiles')
      .select('id, full_name, email, phone, role, profile_picture_url')
      .eq('id', authUser.id)
      .maybeSingle();
    if (error) throw error;
    if (!data) throw new Error('Your account profile is missing. Contact CrewLink support.');

    return {
      id: authUser.id,
      name: data.full_name,
      email: data.email || authUser.email,
      role: normalizeRole(data.role),
      phone: data.phone,
      profilePicture: data.profile_picture_url
    };
  }

  return {
    async login({ email, password }) {
      validateCredentials(email, password);
      const { data, error } = await client.auth.signInWithPassword({
        email: email.trim(),
        password
      });
      if (error) throw error;
      if (!data.user || !data.session) throw new Error('Supabase did not return an authenticated session.');

      return {
        user: await getProfile(data.user),
        access: data.session.access_token,
        refresh: data.session.refresh_token
      };
    },

    async register(form) {
      const name = form.name?.trim();
      const email = form.email?.trim();
      if (!name) throw new Error('Enter your full name.');
      validateCredentials(email, form.password);
      if (form.password.length < 6) throw new Error('Your password must be at least 6 characters.');
      if (!['requester', 'worker'].includes(form.role)) throw new Error('Choose a valid account type.');

      const { data, error } = await client.auth.signUp({
        email: email.toLowerCase(),
        password: form.password,
        options: {
          data: {
            full_name: name,
            phone: form.phone?.trim() || null,
            role: form.role === 'requester' ? 'customer' : 'worker',
            skills: form.skills || ['General Labor']
          }
        }
      });
      if (error) throw error;
      if (!data.user) throw new Error('Supabase did not return a registered user.');

      if (!data.session) {
        return { user: null, access: null, refresh: null, requiresEmailConfirmation: true };
      }

      return {
        user: await getProfile(data.user),
        access: data.session.access_token,
        refresh: data.session.refresh_token,
        requiresEmailConfirmation: false
      };
    },

    async restore() {
      const { data, error } = await client.auth.getSession();
      if (error) throw error;
      if (!data.session) return null;

      return {
        user: await getProfile(data.session.user),
        access: data.session.access_token,
        refresh: data.session.refresh_token
      };
    },

    async signOut() {
      const { error } = await client.auth.signOut();
      if (!error) return null;

      const { error: localError } = await client.auth.signOut({ scope: 'local' });
      if (localError) throw localError;
      return error;
    },

    onAuthStateChange(callback) {
      const { data } = client.auth.onAuthStateChange((event, session) => {
        callback(event, session);
      });
      return () => data.subscription.unsubscribe();
    }
  };
}

export function getDashboardPath(role, from) {
  return from || `/app/${normalizeRole(role)}`;
}

export function getAuthErrorMessage(error) {
  const message = String(error?.message || '').toLowerCase();
  const code = error?.code;
  if (code === 'invalid_credentials' || message.includes('invalid login credentials')) {
    return 'The email or password is incorrect.';
  }
  if (message.includes('already registered') || message.includes('user already exists')) {
    return 'An account with this email already exists. Try signing in instead.';
  }
  if (message.includes('failed to fetch') || message.includes('network')) {
    return 'Could not reach the authentication service. Check your connection and try again.';
  }
  return error?.message || 'We could not complete that request. Please try again.';
}
