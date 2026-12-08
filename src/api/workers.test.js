import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorkersApi } from './workers.js';

const WORKER_ID = '44444444-4444-4444-8444-444444444444';

function createClient({ workerProfile = { user_id: WORKER_ID }, invitations = { data: [], error: null } } = {}) {
  const calls = [];
  const client = {
    auth: { getUser: async () => ({ data: { user: { id: WORKER_ID } }, error: null }) },
    from(table) {
      const call = { table, filters: [], selected: null };
      calls.push(call);
      const query = {
        select(columns) { call.selected = columns; return query; },
        eq(column, value) { call.filters.push([column, value]); return query; },
        order(column, options) { call.order = [column, options]; return query; },
        async maybeSingle() { return { data: workerProfile, error: null }; },
        then(resolve, reject) {
          return Promise.resolve(invitations).then(resolve, reject);
        }
      };
      return query;
    }
  };
  return { client, calls };
}

test('workersApi.requests works as a detached query function without dashboard data', async () => {
  const { client, calls } = createClient();
  const api = createWorkersApi(() => client);
  api.dashboard = () => { throw new Error('dashboard data is unavailable'); };

  const queryFn = api.requests;
  assert.deepEqual(await queryFn(), []);
  assert.deepEqual(calls.map(({ table }) => table), ['worker_profiles', 'job_invitations']);
  assert.deepEqual(calls[0].filters, [['user_id', WORKER_ID]]);
  assert.deepEqual(calls[1].filters, [['worker_id', WORKER_ID], ['status', 'pending']]);
});

test('workersApi.requests maps pending invitations for the authenticated worker', async () => {
  const invitation = {
    id: 'invitation-1',
    job_id: 'job-1',
    offered_pay: '750.00',
    distance_km: 2.4,
    expires_at: '2026-12-08T12:00:00.000Z',
    job: {
      job_code: 'CL-2501',
      category_name: 'Home shifting',
      duration_hours: 3,
      location_address: 'Indiranagar, Bengaluru'
    }
  };
  const { client } = createClient({ invitations: { data: [invitation], error: null } });
  const api = createWorkersApi(() => client);

  assert.deepEqual(await api.requests(), [{
    id: 'invitation-1',
    jobId: 'CL-2501',
    type: 'Home shifting',
    distance: 2.4,
    duration: 3,
    pay: 750,
    address: 'Indiranagar, Bengaluru',
    expiresAt: new Date(invitation.expires_at).getTime()
  }]);
});

test('workersApi.requests returns an empty list when there are no pending invitations', async () => {
  const { client } = createClient({ invitations: { data: null, error: null } });
  const api = createWorkersApi(() => client);

  assert.deepEqual(await api.requests(), []);
});

test('workersApi.requests reports a missing worker profile without querying invitations', async () => {
  const { client, calls } = createClient({ workerProfile: null });
  const api = createWorkersApi(() => client);

  await assert.rejects(() => api.requests(), /Your worker profile is missing/);
  assert.deepEqual(calls.map(({ table }) => table), ['worker_profiles']);
});

test('workersApi.requests reports Supabase invitation query errors', async () => {
  const { client } = createClient({ invitations: { data: null, error: { message: 'permission denied' } } });
  const api = createWorkersApi(() => client);

  await assert.rejects(() => api.requests(), /permission denied/);
});