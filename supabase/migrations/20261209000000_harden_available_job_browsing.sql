-- Keep open-job browsing on the role-checked, non-sensitive RPC projection.
DROP POLICY IF EXISTS "Workers can browse open jobs" ON public.jobs;

DROP FUNCTION IF EXISTS public.get_available_jobs(UUID);

CREATE FUNCTION public.get_available_jobs(p_job_id UUID DEFAULT NULL)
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
