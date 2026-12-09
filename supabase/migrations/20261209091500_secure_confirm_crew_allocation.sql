CREATE OR REPLACE FUNCTION public.confirm_crew_allocation(
    p_job_id UUID,
    p_worker_ids UUID[]
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_user_id UUID := auth.uid();
    v_is_service_role BOOLEAN := COALESCE(auth.role() = 'service_role', false);
    v_job public.jobs%ROWTYPE;
    v_worker_id UUID;
    v_worker_pay NUMERIC;
    v_assigned_count INTEGER;
    v_requested_new_count INTEGER;
    v_assignment_id UUID;
    v_final_status public.job_status;
BEGIN
    IF v_user_id IS NULL AND NOT v_is_service_role THEN
        RAISE EXCEPTION 'Authentication is required to allocate a crew'
          USING ERRCODE = '42501';
    END IF;

    SELECT j.*
    INTO v_job
    FROM public.jobs AS j
    WHERE j.id = p_job_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Job not found';
    END IF;

    IF NOT v_is_service_role
       AND v_job.customer_id IS DISTINCT FROM v_user_id
       AND NOT public.is_admin() THEN
        RAISE EXCEPTION 'Only the job owner or an administrator can allocate crew'
          USING ERRCODE = '42501';
    END IF;

    IF v_job.status NOT IN (
        'pending_crew'::public.job_status,
        'partially_allocated'::public.job_status
    ) THEN
        RAISE EXCEPTION 'Job is not open for crew allocation (current status: %)', v_job.status;
    END IF;

    IF p_worker_ids IS NULL OR pg_catalog.cardinality(p_worker_ids) = 0 THEN
        RAISE EXCEPTION 'Select at least one worker for crew allocation';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM pg_catalog.unnest(p_worker_ids) AS requested(worker_id)
        WHERE requested.worker_id IS NULL
    ) THEN
        RAISE EXCEPTION 'Worker IDs cannot contain null values';
    END IF;

    IF (
        SELECT pg_catalog.count(DISTINCT requested.worker_id)
        FROM pg_catalog.unnest(p_worker_ids) AS requested(worker_id)
    ) <> pg_catalog.cardinality(p_worker_ids) THEN
        RAISE EXCEPTION 'Worker IDs must not contain duplicates';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM pg_catalog.unnest(p_worker_ids) AS requested(worker_id)
        LEFT JOIN public.profiles AS p
          ON p.id = requested.worker_id
        LEFT JOIN public.worker_profiles AS wp
          ON wp.user_id = requested.worker_id
        WHERE p.id IS NULL
           OR p.role IS DISTINCT FROM 'worker'::public.user_role
           OR wp.user_id IS NULL
           OR wp.verification_status IS DISTINCT FROM 'approved'::public.verification_status
    ) THEN
        RAISE EXCEPTION 'Every selected worker must have an approved worker profile'
          USING ERRCODE = '42501';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM pg_catalog.unnest(p_worker_ids) AS requested(worker_id)
        JOIN public.job_assignments AS ja
          ON ja.job_id = p_job_id
         AND ja.worker_id = requested.worker_id
        WHERE ja.status IN (
            'completed'::public.assignment_status,
            'no_show'::public.assignment_status
        )
    ) THEN
        RAISE EXCEPTION 'A selected worker already has a completed or no-show assignment for this job'
          USING ERRCODE = '23514';
    END IF;

    SELECT pg_catalog.count(*)::INTEGER
    INTO v_assigned_count
    FROM public.job_assignments AS ja
    WHERE ja.job_id = p_job_id
      AND ja.status IN (
          'assigned'::public.assignment_status,
          'checked_in'::public.assignment_status,
          'in_progress'::public.assignment_status
      );

    SELECT pg_catalog.count(*)::INTEGER
    INTO v_requested_new_count
    FROM pg_catalog.unnest(p_worker_ids) AS requested(worker_id)
    LEFT JOIN public.job_assignments AS ja
      ON ja.job_id = p_job_id
     AND ja.worker_id = requested.worker_id
    WHERE ja.id IS NULL
       OR ja.status = 'cancelled'::public.assignment_status;

    IF v_assigned_count + v_requested_new_count > v_job.workers_needed THEN
        RAISE EXCEPTION 'Selected workers exceed the remaining crew capacity'
          USING ERRCODE = '23514';
    END IF;

    v_worker_pay := pg_catalog.round(
        v_job.estimated_total / pg_catalog.greatest(v_job.workers_needed, 1),
        2
    );

    FOREACH v_worker_id IN ARRAY p_worker_ids LOOP
        v_assignment_id := NULL;

        UPDATE public.job_assignments AS ja
        SET status = 'assigned'::public.assignment_status,
            assigned_at = pg_catalog.now(),
            checked_in_at = NULL,
            completed_at = NULL,
            worker_pay = v_worker_pay
        WHERE ja.job_id = p_job_id
          AND ja.worker_id = v_worker_id
          AND ja.status = 'cancelled'::public.assignment_status
        RETURNING ja.id INTO v_assignment_id;

        IF v_assignment_id IS NULL THEN
            INSERT INTO public.job_assignments (job_id, worker_id, status, worker_pay)
            VALUES (
                p_job_id,
                v_worker_id,
                'assigned'::public.assignment_status,
                v_worker_pay
            )
            ON CONFLICT (job_id, worker_id) DO NOTHING
            RETURNING id INTO v_assignment_id;
        END IF;

        IF v_assignment_id IS NOT NULL THEN
            INSERT INTO public.notifications (user_id, title, message, type, link)
            VALUES (
                v_worker_id,
                'You are assigned to a new crew!',
                'Job: ' || v_job.title || ' at ' || v_job.location_address || ' on ' || v_job.scheduled_date,
                'job_assigned',
                '/app/worker/active'
            );
        END IF;
    END LOOP;

    SELECT pg_catalog.count(*)::INTEGER
    INTO v_assigned_count
    FROM public.job_assignments AS ja
    WHERE ja.job_id = p_job_id
      AND ja.status IN (
          'assigned'::public.assignment_status,
          'checked_in'::public.assignment_status,
          'in_progress'::public.assignment_status
      );

    v_final_status := CASE
        WHEN v_assigned_count >= v_job.workers_needed
          THEN 'crew_ready'::public.job_status
        ELSE 'partially_allocated'::public.job_status
    END;

    UPDATE public.jobs AS j
    SET crew_allocated_count = v_assigned_count,
        status = v_final_status,
        updated_at = pg_catalog.now()
    WHERE j.id = p_job_id;

    RETURN pg_catalog.jsonb_build_object(
        'job_id', p_job_id,
        'allocated_count', v_assigned_count,
        'status', v_final_status
    );
END;
$$;

REVOKE ALL ON FUNCTION public.confirm_crew_allocation(UUID, UUID[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.confirm_crew_allocation(UUID, UUID[])
  TO authenticated, service_role;
