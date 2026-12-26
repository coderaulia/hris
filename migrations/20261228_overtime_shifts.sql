-- ==================================================
-- Overtime (lembur) and shift scheduling
-- Date: 2026-12-27
-- Purpose:
-- - work_shifts        : shift catalog, managed by HR/superadmin
-- - shift_assignments  : one shift per employee per date
-- - overtime_requests  : request and approval lifecycle, rules enforced
--   by triggers so direct REST calls cannot bypass them
-- - notifications for new and decided overtime requests
-- Requires 20261227_notifications_core.sql. Safe to re-run.
-- ==================================================

BEGIN;

-- Direct manager or same-department manager of the target (never the caller).
CREATE OR REPLACE FUNCTION public.ot_is_team_member(p_employee_id TEXT)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.employees e
    WHERE e.employee_id = p_employee_id
      AND e.employee_id <> auth_employee_id()
      AND (
        e.manager_id = auth_employee_id()
        OR (is_manager() AND coalesce(e.department, '') <> '' AND e.department = auth_department())
      )
  );
$$;

REVOKE ALL ON FUNCTION public.ot_is_team_member(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ot_is_team_member(TEXT) TO authenticated;

-- --------------------------------------------------
-- Shifts
-- --------------------------------------------------
CREATE TABLE IF NOT EXISTS public.work_shifts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 60),
  start_time TIME NOT NULL,
  end_time TIME NOT NULL,
  break_minutes INTEGER NOT NULL DEFAULT 60 CHECK (break_minutes BETWEEN 0 AND 480),
  grace_minutes INTEGER NOT NULL DEFAULT 15 CHECK (grace_minutes BETWEEN 0 AND 240),
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (start_time <> end_time)
);

ALTER TABLE public.work_shifts ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Read work shifts" ON public.work_shifts;
CREATE POLICY "Read work shifts" ON public.work_shifts
FOR SELECT TO authenticated
USING (TRUE);

DROP POLICY IF EXISTS "HR manage work shifts" ON public.work_shifts;
CREATE POLICY "HR manage work shifts" ON public.work_shifts
FOR ALL TO authenticated
USING (is_superadmin() OR is_hr_user())
WITH CHECK (is_superadmin() OR is_hr_user());

REVOKE ALL ON public.work_shifts FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.work_shifts TO authenticated;

-- --------------------------------------------------
-- Shift assignments
-- --------------------------------------------------
CREATE TABLE IF NOT EXISTS public.shift_assignments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id TEXT NOT NULL REFERENCES public.employees(employee_id) ON DELETE CASCADE,
  shift_id UUID NOT NULL REFERENCES public.work_shifts(id) ON DELETE RESTRICT,
  work_date DATE NOT NULL,
  created_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (employee_id, work_date)
);

CREATE INDEX IF NOT EXISTS idx_shift_assignments_date
  ON public.shift_assignments (work_date);

ALTER TABLE public.shift_assignments ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Read shift assignments by scope" ON public.shift_assignments;
CREATE POLICY "Read shift assignments by scope" ON public.shift_assignments
FOR SELECT TO authenticated
USING (
  employee_id = auth_employee_id()
  OR is_superadmin()
  OR is_hr_user()
  OR ot_is_team_member(employee_id)
);

DROP POLICY IF EXISTS "Assign shifts by scope" ON public.shift_assignments;
CREATE POLICY "Assign shifts by scope" ON public.shift_assignments
FOR INSERT TO authenticated
WITH CHECK (is_superadmin() OR is_hr_user() OR ot_is_team_member(employee_id));

DROP POLICY IF EXISTS "Change shifts by scope" ON public.shift_assignments;
CREATE POLICY "Change shifts by scope" ON public.shift_assignments
FOR UPDATE TO authenticated
USING (is_superadmin() OR is_hr_user() OR ot_is_team_member(employee_id))
WITH CHECK (is_superadmin() OR is_hr_user() OR ot_is_team_member(employee_id));

DROP POLICY IF EXISTS "Remove shifts by scope" ON public.shift_assignments;
CREATE POLICY "Remove shifts by scope" ON public.shift_assignments
FOR DELETE TO authenticated
USING (is_superadmin() OR is_hr_user() OR ot_is_team_member(employee_id));

REVOKE ALL ON public.shift_assignments FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.shift_assignments TO authenticated;

CREATE OR REPLACE FUNCTION public.ot_stamp_shift_assignment()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF coalesce(auth.jwt() ->> 'role', '') = 'authenticated' THEN
    NEW.created_by := auth_employee_id();
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.ot_stamp_shift_assignment() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_shift_assignment_stamp ON public.shift_assignments;
CREATE TRIGGER trg_shift_assignment_stamp
BEFORE INSERT OR UPDATE ON public.shift_assignments
FOR EACH ROW EXECUTE FUNCTION public.ot_stamp_shift_assignment();

-- --------------------------------------------------
-- Overtime requests
-- end_time at or before start_time means the work ends the next day.
-- --------------------------------------------------
CREATE TABLE IF NOT EXISTS public.overtime_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id TEXT NOT NULL REFERENCES public.employees(employee_id) ON DELETE CASCADE,
  work_date DATE NOT NULL,
  start_time TIME NOT NULL,
  end_time TIME NOT NULL,
  planned_minutes INTEGER GENERATED ALWAYS AS (
    ((EXTRACT(EPOCH FROM (end_time - start_time))::INTEGER / 60) + 1440) % 1440
  ) STORED,
  reason TEXT NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 500),
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled')),
  approver_id TEXT,
  decided_at TIMESTAMPTZ,
  decision_note TEXT CHECK (length(decision_note) <= 500),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (start_time <> end_time)
);

CREATE INDEX IF NOT EXISTS idx_overtime_requests_employee_date
  ON public.overtime_requests (employee_id, work_date);
CREATE INDEX IF NOT EXISTS idx_overtime_requests_status
  ON public.overtime_requests (status);
CREATE INDEX IF NOT EXISTS idx_overtime_requests_date
  ON public.overtime_requests (work_date);

ALTER TABLE public.overtime_requests ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Read overtime by scope" ON public.overtime_requests;
CREATE POLICY "Read overtime by scope" ON public.overtime_requests
FOR SELECT TO authenticated
USING (
  employee_id = auth_employee_id()
  OR is_superadmin()
  OR is_hr_user()
  OR ot_is_team_member(employee_id)
);

DROP POLICY IF EXISTS "Request own overtime" ON public.overtime_requests;
CREATE POLICY "Request own overtime" ON public.overtime_requests
FOR INSERT TO authenticated
WITH CHECK (employee_id = auth_employee_id() AND status = 'pending');

-- Which status changes are allowed is decided by the guard trigger below.
DROP POLICY IF EXISTS "Update overtime by scope" ON public.overtime_requests;
CREATE POLICY "Update overtime by scope" ON public.overtime_requests
FOR UPDATE TO authenticated
USING (
  employee_id = auth_employee_id()
  OR is_superadmin()
  OR is_hr_user()
  OR ot_is_team_member(employee_id)
)
WITH CHECK (
  employee_id = auth_employee_id()
  OR is_superadmin()
  OR is_hr_user()
  OR ot_is_team_member(employee_id)
);

REVOKE ALL ON public.overtime_requests FROM anon, authenticated;
GRANT SELECT ON public.overtime_requests TO authenticated;
GRANT INSERT (id, employee_id, work_date, start_time, end_time, reason)
  ON public.overtime_requests TO authenticated;
GRANT UPDATE (work_date, start_time, end_time, status, decision_note)
  ON public.overtime_requests TO authenticated;

CREATE OR REPLACE FUNCTION public.ot_guard_overtime()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_actor TEXT;
  v_start TIMESTAMP;
  v_end TIMESTAMP;
  v_status TEXT;
  v_note TEXT;
BEGIN
  -- Seed, SQL editor and service role are trusted; only end users are checked.
  IF coalesce(auth.jwt() ->> 'role', '') = 'authenticated' THEN
    v_actor := auth_employee_id();
    IF v_actor IS NULL THEN
      RAISE EXCEPTION 'No employee profile for this account';
    END IF;

    IF TG_OP = 'INSERT' THEN
      NEW.status := 'pending';
      NEW.approver_id := NULL;
      NEW.decided_at := NULL;
      NEW.decision_note := NULL;
      NEW.created_at := NOW();
    ELSIF OLD.status = 'pending' AND NEW.status = 'cancelled' AND OLD.employee_id = v_actor THEN
      NEW := OLD;
      NEW.status := 'cancelled';
    ELSIF OLD.employee_id = v_actor THEN
      RAISE EXCEPTION 'You can only cancel your own pending overtime request';
    ELSIF OLD.status = 'pending' AND NEW.status IN ('approved', 'rejected')
      AND (is_superadmin() OR is_hr_user() OR ot_is_team_member(OLD.employee_id)) THEN
      v_status := NEW.status;
      v_note := NULLIF(btrim(NEW.decision_note), '');
      NEW := OLD;
      NEW.status := v_status;
      NEW.decision_note := v_note;
      NEW.approver_id := v_actor;
      NEW.decided_at := NOW();
    ELSIF OLD.status <> 'pending' AND (is_superadmin() OR is_hr_user()) THEN
      -- HR/superadmin correction of a decided row.
      IF NEW.status = 'pending' THEN
        RAISE EXCEPTION 'A decided request cannot be reopened';
      END IF;
      NEW.approver_id := v_actor;
      NEW.decided_at := NOW();
    ELSE
      RAISE EXCEPTION 'Not allowed to change this overtime request';
    END IF;
  END IF;

  NEW.updated_at := NOW();

  IF NEW.status IN ('pending', 'approved') THEN
    PERFORM pg_advisory_xact_lock(hashtext('overtime:' || NEW.employee_id));
    v_start := NEW.work_date + NEW.start_time;
    v_end := NEW.work_date + NEW.end_time;
    IF NEW.end_time <= NEW.start_time THEN
      v_end := v_end + INTERVAL '1 day';
    END IF;
    IF EXISTS (
      SELECT 1
      FROM public.overtime_requests o
      WHERE o.employee_id = NEW.employee_id
        AND o.id <> NEW.id
        AND o.status IN ('pending', 'approved')
        AND o.work_date BETWEEN NEW.work_date - 1 AND NEW.work_date + 1
        AND o.work_date + o.start_time < v_end
        AND o.work_date + o.end_time
            + CASE WHEN o.end_time <= o.start_time THEN INTERVAL '1 day' ELSE INTERVAL '0' END > v_start
    ) THEN
      RAISE EXCEPTION 'Overtime overlaps another pending or approved request'
        USING ERRCODE = 'exclusion_violation';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.ot_guard_overtime() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_overtime_guard ON public.overtime_requests;
CREATE TRIGGER trg_overtime_guard
BEFORE INSERT OR UPDATE ON public.overtime_requests
FOR EACH ROW EXECUTE FUNCTION public.ot_guard_overtime();

CREATE OR REPLACE FUNCTION public.ot_notify_overtime()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_name TEXT;
  v_manager TEXT;
  v_when TEXT := to_char(NEW.work_date, 'DD Mon YYYY') || ', '
    || to_char(NEW.start_time, 'HH24:MI') || '-' || to_char(NEW.end_time, 'HH24:MI');
  v_hr RECORD;
BEGIN
  IF TG_OP = 'INSERT' AND NEW.status = 'pending' THEN
    SELECT e.name, m.employee_id INTO v_name, v_manager
    FROM public.employees e
    LEFT JOIN public.employees m ON m.employee_id = e.manager_id AND m.employee_id <> e.employee_id
    WHERE e.employee_id = NEW.employee_id;

    FOR v_hr IN
      SELECT v_manager AS employee_id WHERE v_manager IS NOT NULL
      UNION ALL
      SELECT e.employee_id FROM public.employees e
      WHERE v_manager IS NULL
        AND e.employee_id <> NEW.employee_id
        AND (e.role = 'hr' OR lower(coalesce(e.department, '')) = 'hr'
             OR lower(coalesce(e.department, '')) LIKE '%human resource%')
    LOOP
      PERFORM public.notify_employee(
        v_hr.employee_id, 'overtime_request', 'Overtime request to review',
        coalesce(v_name, NEW.employee_id) || ' requested overtime on ' || v_when,
        'records-overtime', NEW.id::TEXT, 'overtime:new:' || NEW.id);
    END LOOP;
  ELSIF TG_OP = 'UPDATE' AND NEW.approver_id IS NOT NULL
    AND NEW.decided_at IS DISTINCT FROM OLD.decided_at THEN
    PERFORM public.notify_employee(
      NEW.employee_id, 'overtime_decision', 'Overtime ' || NEW.status,
      'Your overtime on ' || v_when || ' is now ' || NEW.status,
      'records-overtime', NEW.id::TEXT,
      'overtime:' || NEW.status || ':' || NEW.id || ':' || extract(epoch FROM NEW.decided_at));
  END IF;
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.ot_notify_overtime() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_overtime_notify ON public.overtime_requests;
CREATE TRIGGER trg_overtime_notify
AFTER INSERT OR UPDATE ON public.overtime_requests
FOR EACH ROW EXECUTE FUNCTION public.ot_notify_overtime();

COMMIT;
