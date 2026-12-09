ALTER TABLE public.jobs
  ADD COLUMN IF NOT EXISTS location_area TEXT;

DROP FUNCTION IF EXISTS public.get_available_jobs(UUID);

CREATE FUNCTION public.get_available_jobs(p_job_id UUID DEFAULT NULL)
RETURNS TABLE (
  id UUID,
  job_code TEXT,
  category_name TEXT,
  title TEXT,
  description TEXT,
  location_area TEXT,
  workers_needed INT,
  workers_allocated INT,
  open_positions INT,
  duration_hours INT,
  scheduled_date DATE,
  scheduled_time TIME,
  estimated_pay NUMERIC,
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
    NULLIF(pg_catalog.btrim(j.location_area), ''),
    j.workers_needed,
    allocation.assigned_count,
    j.workers_needed - allocation.assigned_count,
    j.duration_hours,
    j.scheduled_date,
    j.scheduled_time,
    pg_catalog.round(j.estimated_total / pg_catalog.greatest(j.workers_needed, 1), 2),
    j.status
  FROM public.jobs AS j
  CROSS JOIN LATERAL (
    SELECT pg_catalog.count(*)::INT AS assigned_count
    FROM public.job_assignments AS ja
    WHERE ja.job_id = j.id
      AND ja.status IN (
        'assigned'::public.assignment_status,
        'checked_in'::public.assignment_status,
        'in_progress'::public.assignment_status
      )
  ) AS allocation
  WHERE (p_job_id IS NULL OR j.id = p_job_id)
    AND j.status IN (
      'pending_crew'::public.job_status,
      'partially_allocated'::public.job_status,
      'crew_ready'::public.job_status
    )
    AND allocation.assigned_count < j.workers_needed
    AND (j.scheduled_date + j.scheduled_time) >
        (pg_catalog.now() AT TIME ZONE 'Asia/Kolkata')
  ORDER BY j.scheduled_date, j.scheduled_time, j.created_at DESC;
END;
$$;

REVOKE ALL ON FUNCTION public.get_available_jobs(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_available_jobs(UUID) TO authenticated;
