-- Authorize worker browsing by account role, independently of verification status.
CREATE OR REPLACE FUNCTION public.is_current_user_worker()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.profiles
    WHERE id = (SELECT auth.uid())
      AND role = 'worker'::public.user_role
  );
$$;

REVOKE ALL ON FUNCTION public.is_current_user_worker() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_current_user_worker() TO authenticated;

-- Existing profile policies retain worker self-access and do not expose unverified
-- worker profiles to other users. Invitation reads remain scoped to job participants.
DROP POLICY IF EXISTS "Users can see relevant job invitations" ON public.job_invitations;
DROP POLICY IF EXISTS "Workers can see and respond to their own invitations" ON public.job_invitations;
CREATE POLICY "Users can see relevant job invitations"
  ON public.job_invitations FOR SELECT
  TO authenticated
  USING (
    worker_id = (SELECT auth.uid())
    OR public.is_current_user_job_customer(job_id)
    OR public.is_admin()
  );

CREATE OR REPLACE FUNCTION public.get_available_jobs(p_job_id UUID DEFAULT NULL)
RETURNS TABLE (
  id UUID,
  job_code TEXT,
  category_name TEXT,
  title TEXT,
  description TEXT,
  workers_needed INT,
  duration_hours INT,
  scheduled_date DATE,
  scheduled_time TIME,
  estimated_pay NUMERIC,
  open_positions INT,
  status public.job_status
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF (SELECT auth.uid()) IS NULL OR NOT public.is_current_user_worker() THEN
    RAISE EXCEPTION 'Only authenticated workers can browse available jobs'
      USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT
    j.id,
    j.job_code,
    j.category_name,
    j.title,
    j.description,
    j.workers_needed,
    j.duration_hours,
    j.scheduled_date,
    j.scheduled_time,
    ROUND(j.estimated_total / GREATEST(j.workers_needed, 1), 2),
    j.workers_needed - allocation.assigned_count,
    j.status
  FROM public.jobs j
  CROSS JOIN LATERAL (
    SELECT count(*)::INT AS assigned_count
    FROM public.job_assignments ja
    WHERE ja.job_id = j.id
      AND ja.status <> 'cancelled'::public.assignment_status
  ) allocation
  WHERE (p_job_id IS NULL OR j.id = p_job_id)
    AND j.status IN (
      'pending_crew'::public.job_status,
      'partially_allocated'::public.job_status
    )
    AND allocation.assigned_count < j.workers_needed
    AND (j.scheduled_date + j.scheduled_time) > (now() AT TIME ZONE 'Asia/Kolkata')
  ORDER BY j.scheduled_date, j.scheduled_time, j.created_at DESC;
END;
$$;

REVOKE ALL ON FUNCTION public.get_available_jobs(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_available_jobs(UUID) TO authenticated;

CREATE OR REPLACE FUNCTION public.require_verified_worker_for_assignment()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NEW.status IN (
    'assigned'::public.assignment_status,
    'checked_in'::public.assignment_status,
    'in_progress'::public.assignment_status
  ) AND NOT EXISTS (
    SELECT 1
    FROM public.worker_profiles wp
    JOIN public.profiles p ON p.id = wp.user_id
    WHERE wp.user_id = NEW.worker_id
      AND p.role = 'worker'::public.user_role
      AND wp.verification_status = 'approved'::public.verification_status
  ) THEN
    RAISE EXCEPTION 'Your account needs verification before you can accept or start a job.';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_require_verified_worker_for_assignment ON public.job_assignments;
CREATE TRIGGER trg_require_verified_worker_for_assignment
  BEFORE INSERT OR UPDATE OF status ON public.job_assignments
  FOR EACH ROW EXECUTE FUNCTION public.require_verified_worker_for_assignment();
