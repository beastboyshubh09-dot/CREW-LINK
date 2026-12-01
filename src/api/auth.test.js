import assert from 'node:assert/strict';
import test from 'node:test';
import { getSupabaseConfigError, isMockMode, resolveAuthProvider } from './authConfig.js';
import { createSupabaseAuth, getAuthErrorMessage, getDashboardPath } from './supabaseAuth.js';

function fakeSupabase({ auth = {}, profile = { id: 'user-1', name: 'Crew Member', role: 'requester' } } = {}) {
  const calls = [];
  const client = {
    auth: {
      signInWithPassword: async (input) => {
        calls.push(['signInWithPassword', input]);
        return auth.signInWithPassword || {
          data: { user: { id: 'user-1', email: input.email }, session: { access_token: 'access', refresh_token: 'refresh' } },
          error: null
        };
      },
      signUp: async (input) => {
        calls.push(['signUp', input]);
        return auth.signUp || {
          data: { user: { id: 'user-1', email: input.email }, session: { access_token: 'access', refresh_token: 'refresh' } },
          error: null
        };
      },
      getSession: async () => auth.getSession || ({
        data: { session: { user: { id: 'user-1', email: 'member@example.com' }, access_token: 'restored', refresh_token: 'refresh' } },
        error: null
      }),
      signOut: async () => typeof auth.signOut === 'function' ? auth.signOut() : auth.signOut || ({ error: null }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } })
    },
    from(table) {
      calls.push(['from', table]);
      return {
        select(columns) {
          calls.push(['select', columns]);
          return {
            eq(column, value) {
              calls.push(['eq', column, value]);
              return { maybeSingle: async () => ({ data: profile, error: null }) };
            }
          };
        }
      };
    }
  };
  return { client, calls };
}

test('registers with Supabase and loads the database role from the profile', async () => {
  const { client, calls } = fakeSupabase({ profile: { id: 'user-1', name: 'Crew Member', role: 'worker' } });
  const auth = createSupabaseAuth(client);
  const result = await auth.register({
    name: '  Crew Member  ',
    email: ' member@example.com ',
    password: 'secure-password',
    role: 'worker'
  });

  assert.equal(calls[0][0], 'signUp');
  assert.equal(calls[0][1].options.data.name, 'Crew Member');
  assert.equal(calls[0][1].options.data.role, 'worker');
  assert.deepEqual(result.user, { id: 'user-1', name: 'Crew Member', email: 'member@example.com', role: 'worker' });
  assert.equal(result.access, 'access');
});

test('reports email-confirmation-required signup without treating the user as logged in', async () => {
  const { client } = fakeSupabase({
    auth: { signUp: { data: { user: { id: 'user-1', email: 'member@example.com' }, session: null }, error: null } }
  });
  const result = await createSupabaseAuth(client).register({
    name: 'Crew Member',
    email: 'member@example.com',
    password: 'secure-password',
    role: 'requester'
  });
  assert.equal(result.requiresEmailConfirmation, true);
  assert.equal(result.user, null);
});

test('signs in with an email and password and resolves the stored profile', async () => {
  const { client, calls } = fakeSupabase();
  const result = await createSupabaseAuth(client).login({ email: 'member@example.com', password: 'secret' });
  assert.deepEqual(calls[0], ['signInWithPassword', { email: 'member@example.com', password: 'secret' }]);
  assert.equal(result.user.role, 'requester');
  assert.equal(result.access, 'access');
});

test('surfaces invalid credentials and duplicate registration errors', async () => {
  const invalid = fakeSupabase({
    auth: { signInWithPassword: { data: {}, error: { code: 'invalid_credentials', message: 'Invalid login credentials' } } }
  });
  await assert.rejects(createSupabaseAuth(invalid.client).login({ email: 'member@example.com', password: 'wrong' }));
  assert.equal(getAuthErrorMessage({ code: 'invalid_credentials', message: 'Invalid login credentials' }), 'The email or password is incorrect.');

  const duplicate = fakeSupabase({
    auth: { signUp: { data: {}, error: { message: 'User already registered' } } }
  });
  await assert.rejects(createSupabaseAuth(duplicate.client).register({
    name: 'Crew Member',
    email: 'member@example.com',
    password: 'secure-password',
    role: 'requester'
  }), (error) => error.message === 'User already registered');
  assert.match(getAuthErrorMessage({ message: 'User already registered' }), /already exists/);
});

test('restores a persisted session and fails explicitly when its profile is absent', async () => {
  const restored = await createSupabaseAuth(fakeSupabase().client).restore();
  assert.equal(restored.access, 'restored');
  assert.equal(restored.user.id, 'user-1');

  await assert.rejects(
    createSupabaseAuth(fakeSupabase({ profile: null }).client).restore(),
    /profile is missing/
  );
});

test('uses the profile role for dashboard redirects and rejects invalid signup roles', async () => {
  assert.equal(getDashboardPath('worker'), '/app/worker');
  assert.equal(getDashboardPath('admin', '/requested/path'), '/requested/path');
  const { client } = fakeSupabase();
  await assert.rejects(createSupabaseAuth(client).register({
    name: 'Crew Member',
    email: 'member@example.com',
    password: 'secure-password',
    role: 'admin'
  }), /valid account type/);
});

test('logs out through Supabase', async () => {
  let signedOut = false;
  const { client } = fakeSupabase({ auth: { signOut: async () => { signedOut = true; return { error: null }; } } });
  await createSupabaseAuth(client).signOut();
  assert.equal(signedOut, true);
});

test('requires both public Supabase build variables', () => {
  assert.match(getSupabaseConfigError({}), /VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY/);
  assert.equal(getSupabaseConfigError({
    VITE_SUPABASE_URL: 'https://project.supabase.co',
    VITE_SUPABASE_ANON_KEY: 'public-anon-key'
  }), '');
});

test('never enables mock mode in production', () => {
  assert.equal(isMockMode({ DEV: true, VITE_USE_MOCK: 'true' }), true);
  assert.equal(isMockMode({ DEV: true, VITE_USE_MOCK: 'true', VITE_AUTH_PROVIDER: 'supabase' }), false);
  assert.equal(isMockMode({ DEV: false, PROD: true, VITE_USE_MOCK: 'true' }), false);
  assert.equal(resolveAuthProvider({ DEV: false, PROD: true }), 'supabase');
  assert.throws(() => resolveAuthProvider({ DEV: false, PROD: true, VITE_AUTH_PROVIDER: 'mock' }), /disabled in production/);
});
