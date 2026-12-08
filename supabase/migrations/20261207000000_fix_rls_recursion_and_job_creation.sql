-- Migration: 20261207000000_fix_rls_recursion_and_job_creation.sql
-- Description:
--   1. Reproducibly install & harden SECURITY DEFINER RLS helpers to eliminate
--      circular policy recursion across jobs, job_assignments, job_invitations, and profiles.
--   2. Restore non-recursive profile visibility for approved workers and shared-job counterparts
--      (so My Jobs and Job Detail can resolve worker names/phones via explicit FK hints).
--   3. Harden INSERT/SELECT/UPDATE/DELETE policies across jobs, job_assignments, job_invitations,
--      worker_profiles, and notifications while preserving admin access and customer ownership.
--   4. Add schema-safe PostGIS geometry & category_id sync trigger on jobs, plus get_my_worker_location().

-- 1. Ensure RLS remains enabled on all core tables
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.worker_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.job_invitations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.job_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.disputes ENABLE ROW LEVEL SECURITY;

-- 2. Recursion-safe SECURITY DEFINER helper functions
CREATE OR REPLACE FUNCTION public.is_admin()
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
      AND role = 'admin'::public.user_role
  );
$$;

CREATE OR REPLACE FUNCTION public.is_current_user_assigned_to_job(p_job_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.job_assignments ja
    WHERE ja.job_id = p_job_id
      AND ja.worker_id = (SELECT auth.uid())
  );
$$;

CREATE OR REPLACE FUNCTION public.is_current_user_invited_to_job(p_job_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.job_invitations ji
    WHERE ji.job_id = p_job_id
      AND ji.worker_id = (SELECT auth.uid())
  );
$$;

CREATE OR REPLACE FUNCTION public.is_current_user_job_customer(p_job_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.jobs j
    WHERE j.id = p_job_id
      AND j.customer_id = (SELECT auth.uid())
  );
$$;

CREATE OR REPLACE FUNCTION public.can_read_profile(p_profile_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT
    p_profile_id = (SELECT auth.uid())
    OR public.is_admin()
    OR EXISTS (
      SELECT 1
      FROM public.worker_profiles wp
      WHERE wp.user_id = p_profile_id
        AND wp.verification_status = 'approved'::public.verification_status
    )
    OR EXISTS (
      SELECT 1
      FROM public.job_assignments ja
      JOIN public.jobs j ON j.id = ja.job_id
      WHERE (ja.worker_id = p_profile_id AND j.customer_id = (SELECT auth.uid()))
         OR (j.customer_id = p_profile_id AND ja.worker_id = (SELECT auth.uid()))
    )
    OR EXISTS (
      SELECT 1
      FROM public.job_invitations ji
      JOIN public.jobs j ON j.id = ji.job_id
      WHERE (ji.worker_id = p_profile_id AND j.customer_id = (SELECT auth.uid()))
         OR (j.customer_id = p_profile_id AND ji.worker_id = (SELECT auth.uid()))
    );
$$;

REVOKE ALL ON FUNCTION public.is_admin() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_admin() TO authenticated;

REVOKE ALL ON FUNCTION public.is_current_user_assigned_to_job(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_current_user_assigned_to_job(UUID) TO authenticated;

REVOKE ALL ON FUNCTION public.is_current_user_invited_to_job(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_current_user_invited_to_job(UUID) TO authenticated;

REVOKE ALL ON FUNCTION public.is_current_user_job_customer(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_current_user_job_customer(UUID) TO authenticated;

REVOKE ALL ON FUNCTION public.can_read_profile(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_read_profile(UUID) TO authenticated;

-- 3. Non-recursive RLS policies for profiles
DROP POLICY IF EXISTS "Public profiles are readable by authenticated users" ON public.profiles;
DROP POLICY IF EXISTS "Users can read their own profile" ON public.profiles;
DROP POLICY IF EXISTS "Users can read approved worker or job counterpart profiles" ON public.profiles;
CREATE POLICY "Users can read permitted profiles"
  ON public.profiles FOR SELECT
  TO authenticated
  USING (public.can_read_profile(id));

DROP POLICY IF EXISTS "Users can update their own profile" ON public.profiles;
CREATE POLICY "Users can update their own profile"
  ON public.profiles FOR UPDATE
  TO authenticated
  USING (id = (SELECT auth.uid()))
  WITH CHECK (id = (SELECT auth.uid()));

-- 4. Non-recursive RLS policies for jobs
DROP POLICY IF EXISTS "Customers can see their own jobs" ON public.jobs;
CREATE POLICY "Customers can see their own jobs"
  ON public.jobs FOR SELECT
  TO authenticated
  USING (customer_id = (SELECT auth.uid()) OR public.is_admin());

DROP POLICY IF EXISTS "Assigned workers can see the job" ON public.jobs;
CREATE POLICY "Assigned workers can see the job"
  ON public.jobs FOR SELECT
  TO authenticated
  USING (
    public.is_current_user_assigned_to_job(id)
    OR public.is_current_user_invited_to_job(id)
  );

DROP POLICY IF EXISTS "Customers can create jobs" ON public.jobs;
CREATE POLICY "Customers can create jobs"
  ON public.jobs FOR INSERT
  TO authenticated
  WITH CHECK (
    (
      customer_id = (SELECT auth.uid())
      AND EXISTS (
        SELECT 1
        FROM public.profiles p
        WHERE p.id = (SELECT auth.uid())
          AND p.role IN ('customer'::public.user_role, 'admin'::public.user_role)
      )
    )
    OR public.is_admin()
  );

DROP POLICY IF EXISTS "Customers can update their own jobs" ON public.jobs;
CREATE POLICY "Customers can update their own jobs"
  ON public.jobs FOR UPDATE
  TO authenticated
  USING (customer_id = (SELECT auth.uid()) OR public.is_admin())
  WITH CHECK (customer_id = (SELECT auth.uid()) OR public.is_admin());

DROP POLICY IF EXISTS "Admins have full access to jobs" ON public.jobs;
CREATE POLICY "Admins have full access to jobs"
  ON public.jobs FOR ALL
  TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- 5. Non-recursive RLS policies for job_assignments
DROP POLICY IF EXISTS "Users can see assignments for their jobs or themselves" ON public.job_assignments;
CREATE POLICY "Users can see assignments for their jobs or themselves"
  ON public.job_assignments FOR SELECT
  TO authenticated
  USING (
    worker_id = (SELECT auth.uid())
    OR public.is_current_user_job_customer(job_id)
    OR public.is_admin()
  );

DROP POLICY IF EXISTS "Workers can update their check-in status" ON public.job_assignments;
CREATE POLICY "Workers can update their check-in status"
  ON public.job_assignments FOR UPDATE
  TO authenticated
  USING (worker_id = (SELECT auth.uid()) OR public.is_admin())
  WITH CHECK (worker_id = (SELECT auth.uid()) OR public.is_admin());

DROP POLICY IF EXISTS "Admins have full access to job assignments" ON public.job_assignments;
CREATE POLICY "Admins have full access to job assignments"
  ON public.job_assignments FOR ALL
  TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- 6. Non-recursive & least-privilege RLS policies for job_invitations
DROP POLICY IF EXISTS "Workers can see and respond to their own invitations" ON public.job_invitations;
DROP POLICY IF EXISTS "Users can see relevant job invitations" ON public.job_invitations;
CREATE POLICY "Users can see relevant job invitations"
  ON public.job_invitations FOR SELECT
  TO authenticated
  USING (
    worker_id = (SELECT auth.uid())
    OR public.is_current_user_job_customer(job_id)
    OR public.is_admin()
  );

DROP POLICY IF EXISTS "Workers can respond to their own invitations" ON public.job_invitations;
CREATE POLICY "Workers can respond to their own invitations"
  ON public.job_invitations FOR UPDATE
  TO authenticated
  USING (worker_id = (SELECT auth.uid()) OR public.is_admin())
  WITH CHECK (worker_id = (SELECT auth.uid()) OR public.is_admin());

DROP POLICY IF EXISTS "Admins have full access to job invitations" ON public.job_invitations;
CREATE POLICY "Admins have full access to job invitations"
  ON public.job_invitations FOR ALL
  TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- 7. Notifications: allow admins to notify workers on verification decisions
DROP POLICY IF EXISTS "Users can see and manage their own notifications" ON public.notifications;
DROP POLICY IF EXISTS "Users can read and mark own notifications" ON public.notifications;
CREATE POLICY "Users can read own notifications"
  ON public.notifications FOR SELECT
  TO authenticated
  USING (user_id = (SELECT auth.uid()) OR public.is_admin());

DROP POLICY IF EXISTS "Users can update own notifications" ON public.notifications;
CREATE POLICY "Users can update own notifications"
  ON public.notifications FOR UPDATE
  TO authenticated
  USING (user_id = (SELECT auth.uid()) OR public.is_admin())
  WITH CHECK (user_id = (SELECT auth.uid()) OR public.is_admin());

DROP POLICY IF EXISTS "Admins can manage notifications" ON public.notifications;
CREATE POLICY "Admins can manage notifications"
  ON public.notifications FOR ALL
  TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- 8. Protect admin-only and immutable columns on worker_profiles, job_assignments, and job_invitations
CREATE OR REPLACE FUNCTION public.protect_worker_profile_fields()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF current_user IN ('postgres', 'supabase_admin')
     OR COALESCE(current_setting('request.jwt.claim.role', true), '') = 'service_role'
     OR public.is_admin() THEN
    RETURN NEW;
  END IF;

  IF NEW.verification_status IS DISTINCT FROM OLD.verification_status
     OR NEW.verified_at IS DISTINCT FROM OLD.verified_at
     OR NEW.verified_by IS DISTINCT FROM OLD.verified_by
     OR NEW.verification_notes IS DISTINCT FROM OLD.verification_notes
     OR NEW.rating IS DISTINCT FROM OLD.rating
     OR NEW.rating_count IS DISTINCT FROM OLD.rating_count
     OR NEW.completed_jobs IS DISTINCT FROM OLD.completed_jobs
     OR NEW.no_show_count IS DISTINCT FROM OLD.no_show_count THEN
    RAISE EXCEPTION 'Only an administrator can modify worker verification or rating metrics'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_worker_profile_fields ON public.worker_profiles;
CREATE TRIGGER trg_protect_worker_profile_fields
  BEFORE UPDATE ON public.worker_profiles
  FOR EACH ROW EXECUTE FUNCTION public.protect_worker_profile_fields();

CREATE OR REPLACE FUNCTION public.protect_worker_assignment_fields()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF current_user IN ('postgres', 'supabase_admin')
     OR COALESCE(current_setting('request.jwt.claim.role', true), '') = 'service_role'
     OR public.is_admin() THEN
    RETURN NEW;
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.job_id IS DISTINCT FROM OLD.job_id
     OR NEW.worker_id IS DISTINCT FROM OLD.worker_id
     OR NEW.worker_pay IS DISTINCT FROM OLD.worker_pay
     OR NEW.assigned_at IS DISTINCT FROM OLD.assigned_at THEN
    RAISE EXCEPTION 'Workers cannot modify immutable assignment fields'
      USING ERRCODE = '42501';
  END IF;

  IF NEW.status NOT IN ('assigned', 'checked_in', 'in_progress', 'completed') THEN
    RAISE EXCEPTION 'Invalid worker assignment status: %', NEW.status
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_worker_assignment_fields ON public.job_assignments;
CREATE TRIGGER trg_protect_worker_assignment_fields
  BEFORE UPDATE ON public.job_assignments
  FOR EACH ROW EXECUTE FUNCTION public.protect_worker_assignment_fields();

CREATE OR REPLACE FUNCTION public.protect_worker_invitation_fields()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF current_user IN ('postgres', 'supabase_admin')
     OR COALESCE(current_setting('request.jwt.claim.role', true), '') = 'service_role'
     OR public.is_admin() THEN
    RETURN NEW;
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.job_id IS DISTINCT FROM OLD.job_id
     OR NEW.worker_id IS DISTINCT FROM OLD.worker_id
     OR NEW.offered_pay IS DISTINCT FROM OLD.offered_pay
     OR NEW.distance_km IS DISTINCT FROM OLD.distance_km
     OR NEW.expires_at IS DISTINCT FROM OLD.expires_at
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Workers cannot modify immutable invitation fields'
      USING ERRCODE = '42501';
  END IF;

  IF NEW.status NOT IN ('accepted', 'declined') THEN
    RAISE EXCEPTION 'Invalid invitation response status: %', NEW.status
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_worker_invitation_fields ON public.job_invitations;
CREATE TRIGGER trg_protect_worker_invitation_fields
  BEFORE UPDATE ON public.job_invitations
  FOR EACH ROW EXECUTE FUNCTION public.protect_worker_invitation_fields();

-- 9. Schema-safe PostGIS helpers: job geometry + category sync trigger & worker location RPC
DO $$
DECLARE
  v_postgis_schema TEXT;
BEGIN
  SELECT n.nspname
  INTO v_postgis_schema
  FROM pg_extension e
  JOIN pg_namespace n ON n.oid = e.extnamespace
  WHERE e.extname = 'postgis';

  IF v_postgis_schema IS NULL THEN
    RAISE EXCEPTION 'PostGIS extension is not installed. Run initial schema migration first.';
  END IF;

  EXECUTE format($fn$
    CREATE OR REPLACE FUNCTION public.sync_job_defaults_and_geom()
    RETURNS TRIGGER
    LANGUAGE plpgsql
    SET search_path = public, %1$I
    AS $body$
    DECLARE
      v_category_id UUID;
    BEGIN
      IF NEW.location_lat IS NOT NULL AND NEW.location_lng IS NOT NULL THEN
        IF NEW.location_geom IS NULL
           OR (TG_OP = 'UPDATE' AND (NEW.location_lat IS DISTINCT FROM OLD.location_lat OR NEW.location_lng IS DISTINCT FROM OLD.location_lng)
               AND NEW.location_geom IS NOT DISTINCT FROM OLD.location_geom) THEN
          NEW.location_geom := %1$I.ST_SetSRID(
            %1$I.ST_MakePoint(NEW.location_lng::double precision, NEW.location_lat::double precision),
            4326
          )::%1$I.geography;
        END IF;
      END IF;

      IF NEW.category_id IS NULL AND NEW.category_name IS NOT NULL THEN
        SELECT c.id INTO v_category_id
        FROM public.categories c
        WHERE LOWER(c.name) = LOWER(TRIM(NEW.category_name))
        LIMIT 1;
        IF v_category_id IS NOT NULL THEN
          NEW.category_id := v_category_id;
        END IF;
      END IF;

      IF TG_OP = 'UPDATE' THEN
        NEW.updated_at := timezone('utc'::text, now());
      END IF;

      RETURN NEW;
    END;
    $body$;
  $fn$, v_postgis_schema);

  EXECUTE format($fn$
    CREATE OR REPLACE FUNCTION public.get_my_worker_location()
    RETURNS TABLE (lat numeric, lng numeric)
    LANGUAGE sql
    STABLE
    SECURITY DEFINER
    SET search_path = ''
    AS $body$
      SELECT
        %1$I.ST_Y(wp.location::%1$I.geometry)::numeric AS lat,
        %1$I.ST_X(wp.location::%1$I.geometry)::numeric AS lng
      FROM public.worker_profiles wp
      WHERE wp.user_id = (SELECT auth.uid())
        AND wp.location IS NOT NULL;
    $body$;
  $fn$, v_postgis_schema);
END $$;

DROP TRIGGER IF EXISTS trg_sync_job_defaults_and_geom ON public.jobs;
CREATE TRIGGER trg_sync_job_defaults_and_geom
  BEFORE INSERT OR UPDATE ON public.jobs
  FOR EACH ROW EXECUTE FUNCTION public.sync_job_defaults_and_geom();

REVOKE ALL ON FUNCTION public.get_my_worker_location() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_worker_location() TO authenticated;

-- 10. Harden confirm_crew_allocation with caller authorization & search_path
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
    v_job RECORD;
    v_worker_id UUID;
    v_worker_pay NUMERIC;
    v_assigned_count INT := 0;
BEGIN
    SELECT * INTO v_job FROM public.jobs WHERE id = p_job_id FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Job not found';
    END IF;

    IF current_user NOT IN ('postgres', 'supabase_admin')
       AND COALESCE(current_setting('request.jwt.claim.role', true), '') <> 'service_role'
       AND v_job.customer_id IS DISTINCT FROM (SELECT auth.uid())
       AND NOT public.is_admin() THEN
        RAISE EXCEPTION 'Only the job owner or an administrator can allocate crew'
          USING ERRCODE = '42501';
    END IF;

    IF v_job.status NOT IN ('pending_crew', 'partially_allocated') THEN
        RAISE EXCEPTION 'Job is not open for crew allocation (current status: %)', v_job.status;
    END IF;

    v_worker_pay := ROUND((v_job.estimated_total / GREATEST(v_job.workers_needed, 1))::numeric, 2);

    FOREACH v_worker_id IN ARRAY p_worker_ids LOOP
        IF NOT EXISTS (
            SELECT 1 FROM public.worker_profiles wp
            WHERE wp.user_id = v_worker_id
              AND wp.verification_status = 'approved'::public.verification_status
        ) THEN
            RAISE EXCEPTION 'Worker % is not approved for allocation', v_worker_id;
        END IF;

        IF NOT EXISTS (
            SELECT 1 FROM public.job_assignments
            WHERE job_id = p_job_id AND worker_id = v_worker_id
        ) THEN
            INSERT INTO public.job_assignments (job_id, worker_id, status, worker_pay)
            VALUES (p_job_id, v_worker_id, 'assigned', v_worker_pay);
        END IF;
    END LOOP;

    SELECT count(*) INTO v_assigned_count
    FROM public.job_assignments
    WHERE job_id = p_job_id AND status <> 'cancelled'::public.assignment_status;

    UPDATE public.jobs
    SET
        crew_allocated_count = v_assigned_count,
        status = CASE
            WHEN v_assigned_count >= workers_needed THEN 'crew_ready'::public.job_status
            ELSE 'partially_allocated'::public.job_status
        END,
        updated_at = timezone('utc'::text, now())
    WHERE id = p_job_id;

    FOREACH v_worker_id IN ARRAY p_worker_ids LOOP
        INSERT INTO public.notifications (user_id, title, message, type, link)
        VALUES (
            v_worker_id,
            'You are assigned to a new crew!',
            'Job: ' || v_job.title || ' at ' || v_job.location_address || ' on ' || v_job.scheduled_date,
            'job_assigned',
            '/app/worker/active'
        );
    END LOOP;

    RETURN jsonb_build_object(
        'job_id', p_job_id,
        'allocated_count', v_assigned_count,
        'status', CASE WHEN v_assigned_count >= v_job.workers_needed THEN 'crew_ready' ELSE 'partially_allocated' END
    );
END;
$$;

REVOKE ALL ON FUNCTION public.confirm_crew_allocation(UUID, UUID[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.confirm_crew_allocation(UUID, UUID[]) TO authenticated;
