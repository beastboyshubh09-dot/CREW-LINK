import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const migrationPath = 'supabase/migrations/20261209091500_secure_confirm_crew_allocation.sql';
const migration = fs.readFileSync(migrationPath, 'utf8');
const schema = fs.readFileSync('supabase/migrations/20261124000001_initial_schema.sql', 'utf8');
const invitationMigration = fs.readFileSync('supabase/migrations/20261208090000_job_invitation_pipeline.sql', 'utf8');
const functionSql = migration.match(
  /CREATE OR REPLACE FUNCTION public\.confirm_crew_allocation\([\s\S]*?\n\$\$;/
)?.[0];

test('allocation RPC authorizes the auth.uid owner/admin and explicit service role without current_user', () => {
  assert.ok(functionSql, 'forward migration defines confirm_crew_allocation');
  assert.match(functionSql, /v_user_id UUID := auth\.uid\(\)/);
  assert.match(functionSql, /v_is_service_role BOOLEAN := COALESCE\(auth\.role\(\) = 'service_role', false\)/);
  assert.match(functionSql, /v_user_id IS NULL AND NOT v_is_service_role/);
  assert.match(functionSql, /NOT v_is_service_role[\s\S]*v_job\.customer_id IS DISTINCT FROM v_user_id[\s\S]*NOT public\.is_admin\(\)/);
  assert.doesNotMatch(functionSql, /\bcurrent_user\b/);
  assert.match(functionSql, /SECURITY DEFINER\s+SET search_path = ''/);
});

test('allocation RPC validates job state, worker list, role, profile, and approval', () => {
  assert.match(functionSql, /FROM public\.jobs AS j[\s\S]*WHERE j\.id = p_job_id\s+FOR UPDATE/);
  assert.match(functionSql, /IF NOT FOUND THEN\s+RAISE EXCEPTION 'Job not found'/);
  assert.match(functionSql, /'pending_crew'::public\.job_status/);
  assert.match(functionSql, /'partially_allocated'::public\.job_status/);
  assert.match(functionSql, /p_worker_ids IS NULL OR pg_catalog\.cardinality\(p_worker_ids\) = 0/);
  assert.match(functionSql, /requested\.worker_id IS NULL/);
  assert.match(functionSql, /count\(DISTINCT requested\.worker_id\)[\s\S]*\) <> pg_catalog\.cardinality\(p_worker_ids\)/);
  assert.match(functionSql, /LEFT JOIN public\.profiles AS p/);
  assert.match(functionSql, /p\.role IS DISTINCT FROM 'worker'::public\.user_role/);
  assert.match(functionSql, /LEFT JOIN public\.worker_profiles AS wp/);
  assert.match(functionSql, /wp\.verification_status IS DISTINCT FROM 'approved'::public\.verification_status/);
});

test('allocation RPC serializes concurrent writers, enforces capacity, and reactivates cancelled rows', () => {
  assert.match(schema, /CONSTRAINT uq_job_worker_assignment UNIQUE \(job_id, worker_id\)/);
  assert.match(functionSql, /FROM public\.jobs AS j[\s\S]*FOR UPDATE/);
  assert.match(functionSql, /v_assigned_count \+ v_requested_new_count > v_job\.workers_needed/);
  assert.match(functionSql, /ja\.status = 'cancelled'::public\.assignment_status/);
  assert.match(functionSql, /ON CONFLICT \(job_id, worker_id\) DO NOTHING/);
  assert.match(functionSql, /RETURNING id INTO v_assignment_id/);
  assert.match(invitationMigration, /FROM public\.jobs\s+WHERE id = v_invitation\.job_id\s+FOR UPDATE/);
});

test('only assigned, checked-in, and in-progress rows consume active crew capacity', () => {
  const activeStatusFilter = /ja\.status IN \(\s*'assigned'::public\.assignment_status,\s*'checked_in'::public\.assignment_status,\s*'in_progress'::public\.assignment_status\s*\)/;
  assert.equal((functionSql.match(new RegExp(activeStatusFilter.source, 'g')) || []).length, 2);

  const allocationCountQueries = functionSql.match(
    /SELECT pg_catalog\.count\(\*\)::INTEGER\s+INTO v_assigned_count[\s\S]*?FROM public\.job_assignments AS ja[\s\S]*?WHERE ja\.job_id = p_job_id[\s\S]*?;(?=\s*(?:SELECT|v_final_status|UPDATE))/g
  ) || [];
  assert.equal(allocationCountQueries.length, 2, 'both current and final counts should be present');
  for (const query of allocationCountQueries) {
    assert.match(query, activeStatusFilter);
    assert.doesNotMatch(query, /'completed'::public\.assignment_status|'no_show'::public\.assignment_status|'cancelled'::public\.assignment_status/);
  }
});

test('completed and no-show assignments reject allocation before writes or notifications', () => {
  const rejectionCheck = functionSql.match(
    /IF EXISTS \([\s\S]*?FROM pg_catalog\.unnest\(p_worker_ids\) AS requested\(worker_id\)[\s\S]*?JOIN public\.job_assignments AS ja[\s\S]*?WHERE ja\.status IN \([\s\S]*?'completed'::public\.assignment_status,[\s\S]*?'no_show'::public\.assignment_status[\s\S]*?\)\s*\) THEN\s+RAISE EXCEPTION 'A selected worker already has a completed or no-show assignment for this job'[\s\S]*?END IF;/
  )?.[0];
  assert.ok(rejectionCheck, 'completed/no-show selected workers must be rejected');

  const rejectionIndex = functionSql.indexOf(rejectionCheck);
  const firstAssignmentWrite = functionSql.search(/(?:UPDATE|INSERT INTO) public\.job_assignments/);
  const notificationWrite = functionSql.indexOf('INSERT INTO public.notifications');
  assert.ok(rejectionIndex >= 0 && rejectionIndex < firstAssignmentWrite);
  assert.ok(rejectionIndex < notificationWrite);
});

test('allocation notifications are limited to newly inserted or reactivated assignments', () => {
  assert.match(functionSql, /IF v_assignment_id IS NOT NULL THEN\s+INSERT INTO public\.notifications/);
  assert.match(functionSql, /v_assignment_id := NULL/);
});

test('allocation RPC remains executable only by authenticated users and service role, never anon', () => {
  assert.match(migration, /REVOKE ALL ON FUNCTION public\.confirm_crew_allocation\(UUID, UUID\[\]\)\s+FROM PUBLIC, anon, authenticated, service_role/);
  assert.match(migration, /GRANT EXECUTE ON FUNCTION public\.confirm_crew_allocation\(UUID, UUID\[\]\)\s+TO authenticated, service_role/);
  assert.doesNotMatch(migration, /GRANT EXECUTE ON FUNCTION public\.confirm_crew_allocation[\s\S]*?TO anon/);
});
