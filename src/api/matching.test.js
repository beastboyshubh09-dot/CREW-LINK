import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const migration = fs.readFileSync('supabase/migrations/20261208090000_job_invitation_pipeline.sql', 'utf8');

test('only approved worker-role accounts receive invitations', () => {
  assert.equal((migration.match(/wp\.verification_status = 'approved'::public\.verification_status/g) || []).length, 3);
  assert.equal((migration.match(/p\.role = 'worker'::public\.user_role/g) || []).length, 3);
  assert.match(migration, /wp\.availability_status = 'available'/);
  assert.match(migration, /wp\.location_sharing_enabled = true/);
  assert.match(migration, /ST_MakePoint\(p_lng::double precision, p_lat::double precision\)/);
  assert.match(migration, /ST_MakePoint\(v_job\.location_lng::double precision, v_job\.location_lat::double precision\)/);
  assert.match(migration, /ST_DWithin\(wp\.location, center_point, p_radius_km \* 1000\.0\)/);
  assert.match(migration, /v_job\.search_radius_km, 15/);
  assert.match(migration, /j\.scheduled_date = v_job\.scheduled_date/);
  assert.match(migration, /'checked_in'::public\.assignment_status/);
  assert.match(migration, /'job_expired'/);
  assert.match(migration, /Only approved workers can accept job invitations/);
});

test('dispatch creates expiring, deduplicated invitations and worker notifications', () => {
  assert.match(migration, /CREATE OR REPLACE FUNCTION public\.dispatch_job_invitations\(/);
  assert.match(migration, /ON CONFLICT \(job_id, worker_id\) DO NOTHING/);
  assert.match(migration, /now\(\) \+ interval '15 minutes'/);
  assert.match(migration, /INSERT INTO public\.notifications/);
  assert.match(migration, /'job_invitation'/);
  assert.match(migration, /AND ji\.expires_at > now\(\)/);
  assert.match(migration, /v_customer_id IS DISTINCT FROM \(SELECT auth\.uid\(\)\)/);
});

test('acceptance creates an assignment and updates job crew state; responses are worker-scoped', () => {
  assert.match(migration, /CREATE OR REPLACE FUNCTION public\.respond_to_job_invitation\(/);
  assert.match(migration, /p_decision IS NULL OR p_decision NOT IN \('accept', 'decline'\)/);
  assert.match(migration, /AND worker_id = \(SELECT auth\.uid\(\)\)/);
  assert.match(migration, /INSERT INTO public\.job_assignments/);
  assert.match(migration, /SET crew_allocated_count = v_assigned_count/);
  assert.match(migration, /'crew_ready'::public\.job_status/);
  assert.match(migration, /'partially_allocated'::public\.job_status/);
  assert.match(migration, /'job_worker_accepted'/);
  assert.match(migration, /REVOKE ALL ON FUNCTION public\.respond_to_job_invitation\(UUID, TEXT\) FROM PUBLIC, anon/);
});

test('SECURITY DEFINER invitation entry points have caller checks and the internal dispatcher is private', () => {
  assert.match(migration, /Only customers can search for available workers/);
  assert.match(migration, /Only the job owner or an administrator can dispatch invitations/);
  assert.match(migration, /Only approved workers can accept job invitations/);
  assert.match(migration, /REVOKE ALL ON FUNCTION public\.dispatch_job_invitations_internal\(UUID\) FROM PUBLIC, anon, authenticated/);
  assert.match(migration, /SET search_path = ''/);
});

test('matching migration does not add invitation or assignment RLS bypass policies', () => {
  assert.doesNotMatch(migration, /DISABLE ROW LEVEL SECURITY/);
  assert.doesNotMatch(migration, /CREATE POLICY/);
});