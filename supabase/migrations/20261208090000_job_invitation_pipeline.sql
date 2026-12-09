-- Dispatch pending jobs to eligible workers and convert accepted invitations
-- into assignments without exposing matching data through the RPC response.
DO $migration$
DECLARE
  v_postgis_schema TEXT;
BEGIN
  SELECT n.nspname
  INTO v_postgis_schema
  FROM pg_extension e
  JOIN pg_namespace n ON n.oid = e.extnamespace
  WHERE e.extname = 'postgis';

  IF v_postgis_schema IS NULL THEN
    RAISE EXCEPTION 'PostGIS extension is not installed. Run the initial schema migration first.';
  END IF;

  DROP FUNCTION IF EXISTS public.find_eligible_workers(NUMERIC, NUMERIC, NUMERIC, TEXT, DATE, INT);

  EXECUTE format($function$
    CREATE FUNCTION public.find_eligible_workers(
      p_lat NUMERIC,
      p_lng NUMERIC,
      p_radius_km NUMERIC DEFAULT 15.0,
      p_category_name TEXT DEFAULT NULL,
      p_scheduled_date DATE DEFAULT NULL,
      p_limit INT DEFAULT 20
    )
    RETURNS TABLE (
      worker_id UUID,
      full_name TEXT,
      rating NUMERIC,
      rating_count INT,
      completed_jobs INT,
      experience_years NUMERIC,
      hourly_rate NUMERIC,
      distance_km NUMERIC,
      lat NUMERIC,
      lng NUMERIC,
      skills TEXT[],
      is_crew_leader BOOLEAN
    )
    LANGUAGE plpgsql
    STABLE
    SECURITY DEFINER
    SET search_path = ''
    AS $body$
    DECLARE
      center_point %1$I.geography;
    BEGIN
      IF (SELECT auth.uid()) IS NULL OR NOT EXISTS (
        SELECT 1
        FROM public.profiles p
        WHERE p.id = (SELECT auth.uid())
          AND p.role IN ('customer'::public.user_role, 'admin'::public.user_role)
      ) THEN
        RAISE EXCEPTION 'Only customers can search for available workers'
          USING ERRCODE = '42501';
      END IF;

      IF p_lat IS NULL OR p_lng IS NULL OR p_radius_km IS NULL OR p_radius_km <= 0 THEN
        RETURN;
      END IF;

      center_point := %1$I.ST_SetSRID(
        %1$I.ST_MakePoint(p_lng::double precision, p_lat::double precision),
        4326
      )::%1$I.geography;

      RETURN QUERY
      SELECT
        p.id AS worker_id,
        p.full_name,
        wp.rating,
        wp.rating_count,
        wp.completed_jobs,
        wp.experience_years,
        wp.hourly_rate,
        ROUND((%1$I.ST_Distance(wp.location, center_point) / 1000.0)::numeric, 2) AS distance_km,
        %1$I.ST_Y(wp.location::%1$I.geometry)::numeric AS lat,
        %1$I.ST_X(wp.location::%1$I.geometry)::numeric AS lng,
        wp.skills,
        wp.is_crew_leader
      FROM public.worker_profiles wp
      JOIN public.profiles p ON p.id = wp.user_id
      WHERE wp.availability_status = 'available'::public.availability_status
        AND wp.verification_status = 'approved'::public.verification_status
        AND p.role = 'worker'::public.user_role
        AND wp.location_sharing_enabled = true
        AND wp.location IS NOT NULL
        AND %1$I.ST_DWithin(wp.location, center_point, p_radius_km * 1000.0)
        AND (
          p_category_name IS NULL
          OR 'General Labor' = ANY(wp.skills)
          OR p_category_name = ANY(wp.skills)
          OR EXISTS (
            SELECT 1 FROM unnest(wp.skills) skill
            WHERE skill ILIKE '%%' || p_category_name || '%%'
          )
        )
        AND NOT EXISTS (
          SELECT 1
          FROM public.job_assignments ja
          JOIN public.jobs j ON j.id = ja.job_id
          WHERE ja.worker_id = wp.user_id
            AND ja.status IN (
              'assigned'::public.assignment_status,
              'checked_in'::public.assignment_status,
              'in_progress'::public.assignment_status
            )
            AND j.status NOT IN ('cancelled'::public.job_status, 'completed'::public.job_status)
            AND j.scheduled_date = p_scheduled_date
        )
      ORDER BY distance_km ASC, wp.rating DESC, wp.completed_jobs DESC
      LIMIT GREATEST(0, LEAST(COALESCE(p_limit, 20), 100));
    END;
    $body$;
  $function$, v_postgis_schema);

  EXECUTE format($function$
    CREATE OR REPLACE FUNCTION public.dispatch_job_invitations_internal(p_job_id UUID)
    RETURNS JSONB
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path = ''
    AS $body$
    DECLARE
      v_job RECORD;
      v_center %1$I.geography;
      v_candidate RECORD;
      v_assigned_count INT;
      v_pending_count INT;
      v_slots INT;
      v_invited_count INT := 0;
      v_invitation_id UUID;
      v_pay NUMERIC;
    BEGIN
      SELECT * INTO v_job
      FROM public.jobs
      WHERE id = p_job_id
      FOR UPDATE;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'Job not found';
      END IF;

      IF v_job.status NOT IN (
        'pending_crew'::public.job_status,
        'partially_allocated'::public.job_status
      ) THEN
        RETURN jsonb_build_object('job_id', p_job_id, 'invited_count', 0, 'remaining_slots', 0);
      END IF;

      IF (v_job.scheduled_date + v_job.scheduled_time) <= (now() AT TIME ZONE 'Asia/Kolkata') THEN
        RETURN jsonb_build_object(
          'job_id', p_job_id,
          'invited_count', 0,
          'remaining_slots', 0,
          'reason', 'job_expired'
        );
      END IF;

      SELECT count(*) INTO v_assigned_count
      FROM public.job_assignments ja
      WHERE ja.job_id = p_job_id
        AND ja.status <> 'cancelled'::public.assignment_status;

      SELECT count(*) INTO v_pending_count
      FROM public.job_invitations ji
      WHERE ji.job_id = p_job_id
        AND ji.status = 'pending'::public.invitation_status
        AND ji.expires_at > now();

      v_slots := GREATEST(0, v_job.workers_needed - v_assigned_count - v_pending_count);
      IF v_slots = 0 THEN
        RETURN jsonb_build_object(
          'job_id', p_job_id,
          'invited_count', 0,
          'pending_count', v_pending_count,
          'remaining_slots', 0
        );
      END IF;

      IF v_job.location_lat IS NULL OR v_job.location_lng IS NULL THEN
        RETURN jsonb_build_object(
          'job_id', p_job_id,
          'invited_count', 0,
          'pending_count', v_pending_count,
          'remaining_slots', v_slots,
          'reason', 'missing_job_coordinates'
        );
      END IF;

      v_center := %1$I.ST_SetSRID(
        %1$I.ST_MakePoint(v_job.location_lng::double precision, v_job.location_lat::double precision),
        4326
      )::%1$I.geography;
      v_pay := ROUND((v_job.estimated_total / GREATEST(v_job.workers_needed, 1))::numeric, 2);

      FOR v_candidate IN
        SELECT
          wp.user_id AS worker_id,
          ROUND((%1$I.ST_Distance(wp.location, v_center) / 1000.0)::numeric, 2) AS distance_km
        FROM public.worker_profiles wp
        JOIN public.profiles p ON p.id = wp.user_id
        WHERE wp.availability_status = 'available'::public.availability_status
          AND wp.verification_status = 'approved'::public.verification_status
          AND p.role = 'worker'::public.user_role
          AND wp.location_sharing_enabled = true
          AND wp.location IS NOT NULL
          AND %1$I.ST_DWithin(wp.location, v_center, COALESCE(v_job.search_radius_km, 15) * 1000.0)
          AND (
            v_job.category_name IS NULL
            OR 'General Labor' = ANY(wp.skills)
            OR v_job.category_name = ANY(wp.skills)
            OR EXISTS (
              SELECT 1 FROM unnest(wp.skills) skill
              WHERE skill ILIKE '%%' || v_job.category_name || '%%'
            )
          )
          AND NOT EXISTS (
            SELECT 1
            FROM public.job_assignments ja
            JOIN public.jobs j ON j.id = ja.job_id
            WHERE ja.worker_id = wp.user_id
              AND ja.status IN (
                'assigned'::public.assignment_status,
                'checked_in'::public.assignment_status,
                'in_progress'::public.assignment_status
              )
              AND j.status NOT IN ('cancelled'::public.job_status, 'completed'::public.job_status)
              AND j.scheduled_date = v_job.scheduled_date
          )
          AND NOT EXISTS (
            SELECT 1 FROM public.job_invitations old_invitation
            WHERE old_invitation.job_id = p_job_id
              AND old_invitation.worker_id = wp.user_id
          )
        ORDER BY distance_km ASC, wp.rating DESC, wp.completed_jobs DESC
        LIMIT v_slots
      LOOP
        INSERT INTO public.job_invitations (
          job_id,
          worker_id,
          status,
          offered_pay,
          distance_km,
          expires_at
        ) VALUES (
          p_job_id,
          v_candidate.worker_id,
          'pending'::public.invitation_status,
          v_pay,
          v_candidate.distance_km,
          now() + interval '15 minutes'
        )
        ON CONFLICT (job_id, worker_id) DO NOTHING
        RETURNING id INTO v_invitation_id;

        IF FOUND THEN
          v_invited_count := v_invited_count + 1;
          INSERT INTO public.notifications (user_id, title, message, type, link, metadata)
          VALUES (
            v_candidate.worker_id,
            'New job request nearby',
            'A ' || v_job.category_name || ' job is available near ' || v_job.location_address,
            'job_invitation',
            '/app/worker/requests',
            jsonb_build_object('job_id', p_job_id, 'invitation_id', v_invitation_id)
          );
        END IF;
      END LOOP;

      RETURN jsonb_build_object(
        'job_id', p_job_id,
        'invited_count', v_invited_count,
        'pending_count', v_pending_count + v_invited_count,
        'remaining_slots', GREATEST(0, v_slots - v_invited_count)
      );
    END;
    $body$;
  $function$, v_postgis_schema);
END;
$migration$;

REVOKE ALL ON FUNCTION public.find_eligible_workers(NUMERIC, NUMERIC, NUMERIC, TEXT, DATE, INT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.find_eligible_workers(NUMERIC, NUMERIC, NUMERIC, TEXT, DATE, INT) TO authenticated;
REVOKE ALL ON FUNCTION public.dispatch_job_invitations_internal(UUID) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.dispatch_job_invitations(p_job_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_customer_id UUID;
BEGIN
  SELECT customer_id INTO v_customer_id
  FROM public.jobs
  WHERE id = p_job_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Job not found';
  END IF;

  IF v_customer_id IS DISTINCT FROM (SELECT auth.uid())
     AND NOT public.is_admin()
     AND COALESCE(current_setting('request.jwt.claim.role', true), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Only the job owner or an administrator can dispatch invitations'
      USING ERRCODE = '42501';
  END IF;

  RETURN public.dispatch_job_invitations_internal(p_job_id);
END;
$$;

REVOKE ALL ON FUNCTION public.dispatch_job_invitations(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.dispatch_job_invitations(UUID) TO authenticated;

CREATE OR REPLACE FUNCTION public.respond_to_job_invitation(
  p_invitation_id UUID,
  p_decision TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_invitation public.job_invitations%ROWTYPE;
  v_job public.jobs%ROWTYPE;
  v_assigned_count INT;
BEGIN
  IF p_decision IS NULL OR p_decision NOT IN ('accept', 'decline') THEN
    RAISE EXCEPTION 'Decision must be accept or decline';
  END IF;

  SELECT * INTO v_invitation
  FROM public.job_invitations
  WHERE id = p_invitation_id
    AND worker_id = (SELECT auth.uid())
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invitation not found or you do not have permission to respond';
  END IF;

  IF v_invitation.status <> 'pending'::public.invitation_status THEN
    RAISE EXCEPTION 'This invitation has already been answered';
  END IF;

  SELECT * INTO v_job
  FROM public.jobs
  WHERE id = v_invitation.job_id
  FOR UPDATE;

  IF v_invitation.expires_at <= now() THEN
    UPDATE public.job_invitations
    SET status = 'expired'::public.invitation_status,
        responded_at = now()
    WHERE id = p_invitation_id;
    PERFORM public.dispatch_job_invitations_internal(v_invitation.job_id);
    RETURN jsonb_build_object('success', false, 'decision', 'expired', 'message', 'This invitation has expired.');
  END IF;

  IF p_decision = 'decline' THEN
    UPDATE public.job_invitations
    SET status = 'declined'::public.invitation_status,
        responded_at = now()
    WHERE id = p_invitation_id;
    PERFORM public.dispatch_job_invitations_internal(v_invitation.job_id);
    RETURN jsonb_build_object('success', true, 'decision', 'decline', 'job_id', v_invitation.job_id);
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.worker_profiles wp
    JOIN public.profiles p ON p.id = wp.user_id
    WHERE wp.user_id = v_invitation.worker_id
      AND p.role = 'worker'::public.user_role
      AND wp.verification_status = 'approved'::public.verification_status
  ) THEN
    RAISE EXCEPTION 'Only approved workers can accept job invitations'
      USING ERRCODE = '42501';
  END IF;

  IF (v_job.scheduled_date + v_job.scheduled_time) <= (now() AT TIME ZONE 'Asia/Kolkata') THEN
    UPDATE public.job_invitations
    SET status = 'expired'::public.invitation_status,
        responded_at = now()
    WHERE id = p_invitation_id;
    RETURN jsonb_build_object(
      'success', false,
      'decision', 'expired',
      'message', 'This job has already started or passed.'
    );
  END IF;

  IF v_job.status NOT IN (
    'pending_crew'::public.job_status,
    'partially_allocated'::public.job_status
  ) THEN
    UPDATE public.job_invitations
    SET status = 'expired'::public.invitation_status,
        responded_at = now()
    WHERE id = p_invitation_id;
    RETURN jsonb_build_object('success', false, 'decision', 'expired', 'message', 'This job no longer has open worker positions.');
  END IF;

  SELECT count(*) INTO v_assigned_count
  FROM public.job_assignments ja
  WHERE ja.job_id = v_invitation.job_id
    AND ja.status <> 'cancelled'::public.assignment_status;

  IF v_assigned_count >= v_job.workers_needed THEN
    UPDATE public.job_invitations
    SET status = 'expired'::public.invitation_status,
        responded_at = now()
    WHERE id = p_invitation_id;
    RETURN jsonb_build_object('success', false, 'decision', 'expired', 'message', 'This job no longer has open worker positions.');
  END IF;

  INSERT INTO public.job_assignments (job_id, worker_id, status, worker_pay)
  VALUES (v_invitation.job_id, v_invitation.worker_id, 'assigned'::public.assignment_status, v_invitation.offered_pay)
  ON CONFLICT (job_id, worker_id) DO NOTHING;

  UPDATE public.job_invitations
  SET status = 'accepted'::public.invitation_status,
      responded_at = now()
  WHERE id = p_invitation_id;

  SELECT count(*) INTO v_assigned_count
  FROM public.job_assignments ja
  WHERE ja.job_id = v_invitation.job_id
    AND ja.status <> 'cancelled'::public.assignment_status;

  UPDATE public.jobs
  SET crew_allocated_count = v_assigned_count,
      status = CASE
        WHEN v_assigned_count >= workers_needed THEN 'crew_ready'::public.job_status
        ELSE 'partially_allocated'::public.job_status
      END,
      updated_at = now()
  WHERE id = v_invitation.job_id;

  INSERT INTO public.notifications (user_id, title, message, type, link, metadata)
  VALUES (
    v_job.customer_id,
    'A worker accepted your job',
    'A worker has accepted ' || v_job.title || '.',
    'job_worker_accepted',
    '/app/requester/jobs/' || v_invitation.job_id::text,
    jsonb_build_object('job_id', v_invitation.job_id)
  );

  PERFORM public.dispatch_job_invitations_internal(v_invitation.job_id);
  RETURN jsonb_build_object('success', true, 'decision', 'accept', 'job_id', v_invitation.job_id);
END;
$$;

REVOKE ALL ON FUNCTION public.respond_to_job_invitation(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.respond_to_job_invitation(UUID, TEXT) TO authenticated;