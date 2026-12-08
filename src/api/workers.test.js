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
        eq(column, value) { call.filters.push(['eq', column, value]); return query; },
        gt(column, value) { call.filters.push(['gt', column, value]); return query; },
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

test('workersApi.requests works for a pending worker as a detached query function without dashboard data', async () => {
  const { client, calls } = createClient({ workerProfile: { user_id: WORKER_ID, verification_status: 'pending' } });
  const api = createWorkersApi(() => client);
  api.dashboard = () => { throw new Error('dashboard data is unavailable'); };

  const queryFn = api.requests;
  assert.deepEqual(await queryFn(), []);
  assert.deepEqual(calls.map(({ table }) => table), ['worker_profiles', 'job_invitations']);
  assert.deepEqual(calls[0].filters, [['eq', 'user_id', WORKER_ID]]);
  assert.deepEqual(calls[1].filters.slice(0, 2), [['eq', 'worker_id', WORKER_ID], ['eq', 'status', 'pending']]);
  assert.equal(calls[1].filters[2][0], 'gt');
  assert.equal(calls[1].filters[2][1], 'expires_at');
  assert.ok(Number.isFinite(Date.parse(calls[1].filters[2][2])));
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

test('workersApi.nearby matches against the requested work date', async () => {
  const rpcCalls = [];
  const client = {
    rpc: async (name, args) => {
      rpcCalls.push([name, args]);
      return { data: [], error: null };
    }
  };
  const api = createWorkersApi(() => client);

  await api.nearby({ lat: 12.9716, lng: 74.842 }, 10, ['Warehouse loading'], '2026-12-20T14:30');

  assert.deepEqual(rpcCalls, [['find_eligible_workers', {
    p_lat: 12.9716,
    p_lng: 74.842,
    p_radius_km: 10,
    p_category_name: 'Warehouse loading',
    p_scheduled_date: '2026-12-20',
    p_limit: 25
  }]]);
});

test('workersApi.respond delegates the authenticated decision to the atomic RPC', async () => {
  const rpcCalls = [];
  const client = {
    rpc: async (name, args) => {
      rpcCalls.push([name, args]);
      return { data: { success: true, decision: 'accept', job_id: 'job-1' }, error: null };
    }
  };
  const api = createWorkersApi(() => client);

  assert.deepEqual(await api.respond('invitation-1', 'accept'), {
    success: true,
    decision: 'accept',
    job_id: 'job-1'
  });
  assert.deepEqual(rpcCalls, [['respond_to_job_invitation', {
    p_invitation_id: 'invitation-1',
    p_decision: 'accept'
  }]]);
});