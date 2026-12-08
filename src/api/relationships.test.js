import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createAdminApi } from './admin.js';
import { formatApiError } from '../utils/errors.js';
import { supabase } from '../lib/supabase.js';

test('no ambiguous worker_profiles <-> profiles embeddings remain in src/api', () => {
  const apiDir = path.resolve('src/api');
  const files = fs.readdirSync(apiDir).filter((f) => f.endsWith('.js') && !f.endsWith('.test.js'));

  for (const file of files) {
    const content = fs.readFileSync(path.join(apiDir, file), 'utf8');
    assert.equal(
      /profile\s*:\s*profiles\s*\(/.test(content),
      false,
      `${file} contains ambiguous profile:profiles(...) embedding`
    );
    assert.equal(
      /worker\s*:\s*worker_profiles\s*\(/.test(content) && content.includes("from('profiles')"),
      false,
      `${file} contains ambiguous worker:worker_profiles(...) embedding from profiles`
    );
  }

  const jobsSrc = fs.readFileSync(path.join(apiDir, 'jobs.js'), 'utf8');
  const adminSrc = fs.readFileSync(path.join(apiDir, 'admin.js'), 'utf8');
  const workersSrc = fs.readFileSync(path.join(apiDir, 'workers.js'), 'utf8');

  assert.match(jobsSrc, /profile:profiles!worker_profiles_user_id_fkey/);
  assert.match(adminSrc, /profile:profiles!worker_profiles_user_id_fkey/);
  assert.match(workersSrc, /worker:worker_profiles!worker_profiles_user_id_fkey/);
});

test('adminApi.verifications uses explicit worker_profiles_user_id_fkey relationship', async () => {
  let selectUsed = '';
  const client = {
    from() {
      return {
        select(cols) {
          selectUsed = cols;
          return {
            eq: async () => ({
              data: [{
                user_id: 'w-1',
                skills: ['Home Shifting'],
                verification_status: 'pending',
                rating: 5,
                id_proof_url: 'https://example.com/id.png',
                id_proof_type: 'Aadhaar',
                is_crew_leader: false,
                created_at: '2026-12-07T00:00:00Z',
                profile: { full_name: 'Kiran', email: 'kiran@example.com', phone: '+919900000003' }
              }],
              error: null
            })
          };
        }
      };
    }
  };

  const api = createAdminApi(() => client);
  const rows = await api.verifications();
  assert.match(selectUsed, /profile:profiles!worker_profiles_user_id_fkey/);
  assert.equal(rows[0].name, 'Kiran');
});

test('formatApiError maps PGRST201, RLS recursion, FK, and network errors cleanly', () => {
  assert.match(formatApiError({ code: 'PGRST201', message: 'ambiguous' }), /ambiguous database relationship/);
  assert.match(formatApiError({ code: '42P17', message: 'infinite recursion detected' }), /recursion/);
  assert.match(formatApiError({ code: '23503', message: 'violates jobs_customer_id_fkey' }), /customer profile is not initialized/);
  assert.match(formatApiError({ message: 'Failed to fetch' }), /Network error/);
});

test('supabase client stays null when unconfigured in test environment', () => {
  assert.equal(supabase, null);
});
