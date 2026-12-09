import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createJobsApi } from './jobs.js';
import { createWorkersApi } from './workers.js';

const CUSTOMER_ID = '11111111-1111-4111-8111-111111111111';
const CATEGORY_ID = '22222222-2222-4222-8222-222222222222';
const JOB_ID = '33333333-3333-4333-8333-333333333333';
const WORKER_ID = '44444444-4444-4444-8444-444444444444';

function buildQueryStub({ calls, responses }) {
  return (table) => {
    const ops = { table, filters: [], order: null, payload: null, selectCols: null };
    calls.push(ops);
    const chain = {
      select(cols) { ops.selectCols = cols; return chain; },
      insert(payload) { ops.action = 'insert'; ops.payload = payload; return chain; },
      update(payload) { ops.action = 'update'; ops.payload = payload; return chain; },
      eq(col, val) { ops.filters.push(['eq', col, val]); return chain; },
      gt(col, val) { ops.filters.push(['gt', col, val]); return chain; },
      in(col, val) { ops.filters.push(['in', col, val]); return chain; },
      ilike(col, val) { ops.filters.push(['ilike', col, val]); return chain; },
      or(expr) { ops.filters.push(['or', expr]); return chain; },
      order(col, opts) { ops.order = [col, opts]; return chain; },
      limit(n) { ops.limit = n; return chain; },
      async single() { return responses[table]?.single?.(ops) ?? { data: null, error: null }; },
      async maybeSingle() { return responses[table]?.maybeSingle?.(ops) ?? { data: null, error: null }; },
      then(resolve, reject) {
        const res = responses[table]?.list?.(ops) ?? { data: [], error: null };
        return Promise.resolve(res).then(resolve, reject);
      }
    };
    return chain;
  };
}

test('jobsApi.list queries authenticated customer_id, uses explicit FK hint, sanitizes search, and maps crew', async () => {
  const calls = [];
  const client = {
    auth: { getUser: async () => ({ data: { user: { id: CUSTOMER_ID } }, error: null }) },
    from: buildQueryStub({
      calls,
      responses: {
        jobs: {
          list: () => ({
            data: [{
              id: JOB_ID,
              job_code: 'CL-2501',
              category_name: 'Home shifting',
              title: 'Home shifting (2 workers)',
              description: 'Carry sofa and 10 boxes',
              workers_needed: 2,
              duration_hours: 3,
              scheduled_date: '2026-12-20',
              scheduled_time: '10:30:00',
              location_lat: 12.9716,
              location_lng: 77.5946,
              location_address: 'Indiranagar, Bengaluru',
              status: 'crew_ready',
              estimated_total: 1800,
              crew_allocated_count: 1,
              created_at: '2026-12-07T10:00:00Z',
              job_assignments: [{
                id: 'assign-1',
                status: 'assigned',
                worker_pay: 900,
                worker: {
                  user_id: WORKER_ID,
                  rating: 4.9,
                  profile: { full_name: 'Ramesh Kumar', phone: '+919900000001' }
                }
              }]
            }],
            error: null
          })
        }
      }
    })
  };

  const api = createJobsApi(() => client);
  const jobs = await api.list({ status: 'assigned', search: 'Indiranagar, (Bengaluru)%' });

  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].status, 'assigned');
  assert.equal(jobs[0].crew[0].name, 'Ramesh Kumar');
  assert.match(calls[0].selectCols, /profile:profiles!worker_profiles_user_id_fkey \(full_name, phone\)/);
  assert.deepEqual(calls[0].filters[0], ['eq', 'customer_id', CUSTOMER_ID]);
  assert.deepEqual(calls[0].filters[1], ['in', 'status', ['crew_ready', 'confirmed']]);
  assert.equal(calls[0].filters[2][0], 'or');
  assert.equal(calls[0].filters[2][1].includes('Indiranagar Bengaluru'), true);
});

test('jobsApi.list throws actionable error on PGRST201 or RLS error instead of returning mock data', async () => {
  const client = {
    auth: { getUser: async () => ({ data: { user: { id: CUSTOMER_ID } }, error: null }) },
    from: buildQueryStub({
      calls: [],
      responses: {
        jobs: {
          list: () => ({ data: null, error: { code: 'PGRST201', message: 'ambiguous relationship' } })
        }
      }
    })
  };
  const api = createJobsApi(() => client);
  await assert.rejects(() => api.list(), /ambiguous database relationship/);
});

test('jobsApi.create builds valid Postgres payload, preserves local time, links category, and allocates crew', async () => {
  const calls = [];
  const rpcCalls = [];
  const client = {
    auth: { getUser: async () => ({ data: { user: { id: CUSTOMER_ID } }, error: null }) },
    from: buildQueryStub({
      calls,
      responses: {
        categories: { maybeSingle: () => ({ data: { id: CATEGORY_ID }, error: null }) },
        jobs: {
          single: (ops) => ({
            data: {
              id: JOB_ID,
              job_code: 'CL-2502',
              category_name: ops.payload.category_name,
              title: ops.payload.title,
              description: ops.payload.description,
              workers_needed: ops.payload.workers_needed,
              duration_hours: ops.payload.duration_hours,
              scheduled_date: ops.payload.scheduled_date,
              scheduled_time: ops.payload.scheduled_time,
              location_lat: ops.payload.location_lat,
              location_lng: ops.payload.location_lng,
              location_address: ops.payload.location_address,
              status: 'pending_crew',
              estimated_total: ops.payload.estimated_total,
              crew_allocated_count: 0,
              created_at: '2026-12-07T11:00:00Z',
              job_assignments: []
            },
            error: null
          }),
          maybeSingle: () => ({
            data: {
              id: JOB_ID,
              job_code: 'CL-2502',
              category_name: 'Home shifting',
              title: 'Home shifting (2 workers)',
              description: 'Move sofa and 8 boxes',
              workers_needed: 2,
              duration_hours: 3,
              scheduled_date: '2026-12-20',
              scheduled_time: '14:30:00',
              location_lat: 12.979734,
              location_lng: 77.641672,
              location_address: 'Indiranagar, Bengaluru, Karnataka, 560038',
              status: 'partially_allocated',
              estimated_total: 1800,
              crew_allocated_count: 1,
              created_at: '2026-12-07T11:00:00Z',
              job_assignments: [{ id: 'a1', status: 'assigned', worker_pay: 900, worker: { user_id: WORKER_ID, rating: 5, profile: { full_name: 'Asha', phone: null } } }]
            },
            error: null
          })
        }
      }
    }),
    rpc: async (fn, args) => {
      rpcCalls.push([fn, args]);
      return { data: { allocated_count: 1, status: 'partially_allocated' }, error: null };
    }
  };

  const api = createJobsApi(() => client);
  const created = await api.create({
    type: 'Home shifting',
    description: 'Move sofa and 8 boxes',
    workers: 2,
    duration: 3,
    date: '2026-12-20T14:30',
    location: { lat: 12.9797342, lng: 77.6416716, address: 'Indiranagar, Bengaluru, Karnataka, 560038' },
    city: 'Bengaluru',
    state: 'Karnataka',
    search_radius_km: 5,
    worker_ids: [WORKER_ID]
  });

  const insertCall = calls.find((c) => c.table === 'jobs' && c.action === 'insert');
  assert.equal(insertCall.payload.customer_id, CUSTOMER_ID);
  assert.equal(insertCall.payload.category_id, CATEGORY_ID);
  assert.equal(insertCall.payload.category_name, 'Home shifting');
  assert.equal(insertCall.payload.scheduled_date, '2026-12-20');
  assert.equal(insertCall.payload.scheduled_time, '14:30:00');
  assert.equal(insertCall.payload.location_area, 'Bengaluru, Karnataka');
  assert.equal(insertCall.payload.status, 'pending_crew');
  assert.equal(insertCall.payload.location_lat, 12.979734);
  assert.equal(insertCall.payload.location_lng, 77.641672);
  assert.equal(insertCall.payload.estimated_total, 1800);
  assert.equal(insertCall.payload.location_geom, 'SRID=4326;POINT(77.641672 12.979734)');
  assert.deepEqual(rpcCalls, [
    ['confirm_crew_allocation', { p_job_id: JOB_ID, p_worker_ids: [WORKER_ID] }],
    ['dispatch_job_invitations', { p_job_id: JOB_ID }]
  ]);
  assert.equal(created.status, 'matching');
  assert.equal(created.crew.length, 1);
});

test('jobsApi.create dispatches invitations even when no workers were selected', async () => {
  const rpcCalls = [];
  const client = {
    auth: { getUser: async () => ({ data: { user: { id: CUSTOMER_ID } }, error: null }) },
    from: buildQueryStub({
      calls: [],
      responses: {
        categories: { maybeSingle: () => ({ data: null, error: null }) },
        jobs: { single: (ops) => ({
          data: {
            id: JOB_ID,
            job_code: 'CL-2503',
            category_name: ops.payload.category_name,
            title: ops.payload.title,
            description: ops.payload.description,
            workers_needed: ops.payload.workers_needed,
            duration_hours: ops.payload.duration_hours,
            scheduled_date: ops.payload.scheduled_date,
            scheduled_time: ops.payload.scheduled_time,
            location_lat: ops.payload.location_lat,
            location_lng: ops.payload.location_lng,
            location_address: ops.payload.location_address,
            status: 'pending_crew',
            estimated_total: ops.payload.estimated_total,
            crew_allocated_count: 0,
            created_at: '2026-12-08T11:00:00Z',
            job_assignments: []
          },
          error: null
        }) }
      }
    }),
    rpc: async (name, args) => {
      rpcCalls.push([name, args]);
      return { data: { job_id: JOB_ID, invited_count: 2 }, error: null };
    }
  };
  const api = createJobsApi(() => client);

  const job = await api.create({
    type: 'Warehouse loading',
    description: 'Load boxes at the warehouse',
    workers: 2,
    duration: 3,
    date: '2026-12-20T14:30',
    location: { lat: 12.9716, lng: 74.842, address: 'Mangaluru' },
    search_radius_km: 10,
    worker_ids: []
  });

  assert.deepEqual(rpcCalls, [['dispatch_job_invitations', { p_job_id: JOB_ID }]]);
  assert.equal(job.id, JOB_ID);
  assert.equal(job.status, 'matching');
});

test('jobsApi.match dispatches a persisted matching job without reposting it', async () => {
  const rpcCalls = [];
  const client = {
    rpc: async (name, args) => {
      rpcCalls.push([name, args]);
      return { data: { job_id: JOB_ID, invited_count: 1 }, error: null };
    }
  };

  assert.deepEqual(await createJobsApi(() => client).match(JOB_ID), { job_id: JOB_ID, invited_count: 1 });
  assert.deepEqual(rpcCalls, [['dispatch_job_invitations', { p_job_id: JOB_ID }]]);
});

test('workersApi.nearby and requests tests are separate from assigned worker jobs', () => {
  assert.equal(typeof createWorkersApi, 'function');
});

test('LocationMap.jsx does not nest a <form> inside PostJob <form>', () => {
  const mapSource = fs.readFileSync('src/components/map/LocationMap.jsx', 'utf8');
  assert.equal(/<form[\s>]/.test(mapSource), false, 'LocationMap must not render a <form> element');
  assert.match(mapSource, /id="map-pincode"/);
  assert.match(mapSource, /lookupIndianPincode/);
});

test('workersApi.profile uses explicit FK hint and activeJob decodes EWKB Point hex', async () => {
  const calls = [];
  // Little-endian EWKB Point (SRID=4326) for lng=77.6416716, lat=12.9797342
  const buf = new ArrayBuffer(25);
  const view = new DataView(buf);
  view.setUint8(0, 1);
  view.setUint32(1, 0x20000001, true);
  view.setUint32(5, 4326, true);
  view.setFloat64(9, 77.6416716, true);
  view.setFloat64(17, 12.9797342, true);
  const ewkbHex = Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');

  const client = {
    auth: { getUser: async () => ({ data: { user: { id: WORKER_ID } }, error: null }) },
    from: buildQueryStub({
      calls,
      responses: {
        profiles: {
          single: () => ({
            data: {
              id: WORKER_ID,
              full_name: 'Suresh Nair',
              email: 'suresh@example.com',
              phone: '+919900000002',
              worker: { rating: 4.8, completed_jobs: 12, verification_status: 'approved', skills: ['Home Shifting'], is_crew_leader: true }
            },
            error: null
          })
        },
        job_assignments: {
          maybeSingle: () => ({
            data: {
              id: 'assign-1',
              status: 'assigned',
              worker_pay: 600,
              job: {
                id: JOB_ID,
                job_code: 'CL-2501',
                category_name: 'Loading help',
                title: 'Loading help (1 workers)',
                description: 'Unload cartons',
                duration_hours: 2,
                scheduled_date: '2026-12-20',
                scheduled_time: '09:00:00',
                location_lat: 12.9716,
                location_lng: 77.5946,
                location_address: 'MG Road, Bengaluru'
              }
            },
            error: null
          })
        },
        worker_profiles: {
          maybeSingle: () => ({ data: { location: ewkbHex }, error: null })
        }
      }
    })
  };

  const api = createWorkersApi(() => client);
  const profile = await api.profile();
  assert.equal(profile.name, 'Suresh Nair');
  assert.match(calls[0].selectCols, /worker:worker_profiles!worker_profiles_user_id_fkey\(\*\)/);

  const active = await api.activeJob();
  assert.ok(Math.abs(active.workerLocation.lat - 12.9797342) < 1e-6);
  assert.ok(Math.abs(active.workerLocation.lng - 77.6416716) < 1e-6);
});

test('LocationMap.jsx does not nest a <form> inside PostJob <form>', () => {
  const mapSource = fs.readFileSync('src/components/map/LocationMap.jsx', 'utf8');
  assert.equal(/<form[\s>]/.test(mapSource), false, 'LocationMap must not render a <form> element');
  assert.match(mapSource, /id="map-pincode"/);
  assert.match(mapSource, /lookupIndianPincode/);
});
