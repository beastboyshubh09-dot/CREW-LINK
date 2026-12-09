import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createWorkersApi } from './workers.js';

const WORKER_ID = '44444444-4444-4444-8444-444444444444';

function createClient({ workerProfile = { user_id: WORKER_ID }, invitations = { data: [], error: null } } = {}) {
  const calls = [];
  const client = {
    auth: { getUser: async () => ({ data: { user: { id: WORKER_ID } }, error: null }) },
    rpc: async () => ({ data: [], error: null }),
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

test('available jobs are returned without consulting worker verification or invitations', async () => {
  const job = {
    id: 'job-1',
    job_code: 'CL-2501',
    category_name: 'Home shifting',
    title: 'Help move furniture',
    description: 'Move a sofa and boxes',
    location_area: 'Bengaluru, Karnataka',
    workers_needed: 2,
    workers_allocated: 1,
    duration_hours: 3,
    scheduled_date: '2026-12-20',
    scheduled_time: '10:30:00',
    estimated_pay: 900,
    open_positions: 1,
    status: 'partially_allocated'
  };

  const rpcCalls = [];
  const client = {
    auth: { getUser: async () => ({ data: { user: { id: WORKER_ID } }, error: null }) },
    rpc: async (name, args) => {
      rpcCalls.push([name, args]);
      return { data: [job], error: null };
    },
    from() {
      throw new Error('Available jobs must not depend on worker profiles or invitations');
    }
  };
  const api = createWorkersApi(() => client);

  assert.deepEqual(await api.availableJobs(), [{
    id: 'job-1',
    jobCode: 'CL-2501',
    category: 'Home shifting',
    title: 'Help move furniture',
    description: 'Move a sofa and boxes',
    locationArea: 'Bengaluru, Karnataka',
    workersNeeded: 2,
    workersAllocated: 1,
    openPositions: 1,
    durationHours: 3,
    scheduledAt: '2026-12-20T10:30:00',
    estimatedPay: 900,
    status: 'partially_allocated'
  }]);
  assert.deepEqual(rpcCalls, [['get_available_jobs', { p_job_id: null }]]);
});

test('all worker verification states use a role-only browse check', () => {
  const migration = fs.readFileSync('supabase/migrations/20261208093000_worker_job_browsing.sql', 'utf8');
  const workerCheck = migration.match(/CREATE OR REPLACE FUNCTION public\.is_current_user_worker\(\)[\s\S]*?\n\$\$;/)?.[0];
  assert.ok(workerCheck, 'worker role helper should be defined');
  assert.match(workerCheck, /role = 'worker'::public\.user_role/);
  assert.doesNotMatch(workerCheck, /worker_profiles|verification_status|verified_at/);
});

test('available-job RPC filters expired, cancelled, and allocated jobs and exposes only necessary fields', () => {
  const browsingMigration = fs.readFileSync('supabase/migrations/20261208093000_worker_job_browsing.sql', 'utf8');
  const hardeningMigration = fs.readFileSync('supabase/migrations/20261209000000_harden_available_job_browsing.sql', 'utf8');
  const migration = fs.readFileSync('supabase/migrations/20261209110000_worker_available_job_discovery.sql', 'utf8');
  const rpc = migration.match(/CREATE FUNCTION public\.get_available_jobs\([\s\S]*?\n\$\$;/)?.[0];
  assert.ok(rpc, 'available job RPC should be defined');
  const returnedFields = rpc.match(/RETURNS TABLE \(([\s\S]*?)\n\)/)?.[1];
  const selectedFields = rpc.match(/RETURN QUERY\s+SELECT([\s\S]*?)\s+FROM public\.jobs/)?.[1];
  assert.ok(returnedFields, 'RPC return fields should be declared');
  assert.ok(selectedFields, 'RPC query should select an explicit projection');
  assert.match(migration, /DROP FUNCTION IF EXISTS public\.get_available_jobs\(UUID\);\s*CREATE FUNCTION public\.get_available_jobs/);
  assert.match(hardeningMigration, /DROP POLICY IF EXISTS "Workers can browse open jobs" ON public\.jobs/);
  assert.doesNotMatch(browsingMigration, /CREATE POLICY "Workers can browse open jobs"/);
  assert.match(rpc, /auth\.uid\(\).*NOT public\.is_current_user_worker\(\)/s);
  assert.match(rpc, /'pending_crew'::public\.job_status/);
  assert.match(rpc, /'partially_allocated'::public\.job_status/);
  assert.match(rpc, /'crew_ready'::public\.job_status/);
  assert.match(rpc, /allocation\.assigned_count < j\.workers_needed/);
  assert.match(rpc, /ja\.status IN \([\s\S]*?'assigned'::public\.assignment_status,[\s\S]*?'checked_in'::public\.assignment_status,[\s\S]*?'in_progress'::public\.assignment_status/);
  assert.doesNotMatch(rpc, /'cancelled'::public\.job_status|'completed'::public\.job_status|'expired'::public\.job_status|'draft'::public\.job_status/);
  assert.match(rpc, /j\.scheduled_date \+ j\.scheduled_time\) >\s*\(pg_catalog\.now\(\) AT TIME ZONE 'Asia\/Kolkata'\)/);
  assert.doesNotMatch(rpc, /verification_status|is_verified|is_approved|verified_at|job_invitations|availability_status|location_sharing_enabled|ST_DWithin/);
  assert.doesNotMatch(`${returnedFields}\n${selectedFields}`, /customer_id|phone|email|location_address|location_lat|location_lng|location_geom|crew_allocated_count|created_at/);
  assert.match(returnedFields, /location_area TEXT/);
  assert.match(returnedFields, /workers_allocated INT/);
  assert.match(selectedFields, /NULLIF\(pg_catalog\.btrim\(j\.location_area\), ''\)/);
  assert.match(rpc, /estimated_pay NUMERIC/);
  assert.match(rpc, /pg_catalog\.round\(j\.estimated_total \/ pg_catalog\.greatest\(j\.workers_needed, 1\), 2\)/);
  assert.match(migration, /REVOKE ALL ON FUNCTION public\.get_available_jobs\(UUID\) FROM PUBLIC, anon/);
  assert.doesNotMatch(migration, /DISABLE ROW LEVEL SECURITY/);
});

test('job, profile, invitation, and assignment RLS remains scoped to participants', () => {
  const migration = fs.readFileSync('supabase/migrations/20261207000000_fix_rls_recursion_and_job_creation.sql', 'utf8');
  assert.match(migration, /CREATE POLICY "Customers can see their own jobs"[\s\S]*?USING \(customer_id = \(SELECT auth\.uid\(\)\) OR public\.is_admin\(\)\)/);
  assert.match(migration, /CREATE POLICY "Users can read permitted profiles"[\s\S]*?USING \(public\.can_read_profile\(id\)\)/);
  assert.match(migration, /CREATE POLICY "Users can see assignments for their jobs or themselves"[\s\S]*?worker_id = \(SELECT auth\.uid\(\)\)[\s\S]*?public\.is_current_user_job_customer\(job_id\)/);
  assert.match(migration, /CREATE POLICY "Users can see relevant job invitations"[\s\S]*?worker_id = \(SELECT auth\.uid\(\)\)[\s\S]*?public\.is_current_user_job_customer\(job_id\)/);
});

test('available jobs require an authenticated user and surface RPC errors', async () => {
  const unauthenticated = createWorkersApi(() => ({
    auth: { getUser: async () => ({ data: { user: null }, error: null }) },
    rpc: async () => { throw new Error('RPC must not run for anonymous users'); }
  }));
  await assert.rejects(() => unauthenticated.availableJobs(), /Sign in to access your worker account/);

  const denied = createWorkersApi(() => ({
    auth: { getUser: async () => ({ data: { user: { id: WORKER_ID } }, error: null }) },
    rpc: async () => ({ data: null, error: { message: 'Only authenticated workers can browse available jobs' } })
  }));
  await assert.rejects(() => denied.availableJobs(), /Only authenticated workers can browse available jobs/);
});

test('available job details use the same safe, eligible-job RPC', async () => {
  const rpcCalls = [];
  const job = {
    id: 'job-1',
    job_code: 'CL-2501',
    category_name: 'Home shifting',
    title: 'Help move furniture',
    description: null,
    workers_needed: 2,
    duration_hours: 3,
    scheduled_date: '2026-12-20',
    scheduled_time: '10:30:00',
    estimated_pay: 900,
    open_positions: 2,
    status: 'pending_crew'
  };
  const api = createWorkersApi(() => ({
    auth: { getUser: async () => ({ data: { user: { id: WORKER_ID } }, error: null }) },
    rpc: async (name, args) => {
      rpcCalls.push([name, args]);
      return { data: [job], error: null };
    }
  }));

  assert.equal((await api.availableJob('job-1')).id, 'job-1');
  assert.deepEqual(rpcCalls, [['get_available_jobs', { p_job_id: 'job-1' }]]);
});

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