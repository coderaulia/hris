-- ==================================================
-- Leave: half days, public holidays, approval hardening
-- Date: 2026-12-27
-- Purpose:
-- - day counts become NUMERIC(5,1) so a half day costs 0.5, not 1
-- - public_holidays table (skipped when counting leave days)
-- - no self-approval, team-scoped decisions and balance changes, employees
--   insert only pending requests and may only cancel their own pending ones
-- Safe to re-run.
-- ==================================================

BEGIN;

-- --------------------------------------------------
-- Fractional day counts (the view depends on the columns)
-- --------------------------------------------------
DROP VIEW IF EXISTS public.leave_balance_overview;

ALTER TABLE public.leave_requests
  ALTER COLUMN days_count TYPE NUMERIC(5,1);

ALTER TABLE public.leave_balances
  ALTER COLUMN entitled_days     TYPE NUMERIC(5,1),
  ALTER COLUMN used_days         TYPE NUMERIC(5,1),
  ALTER COLUMN carried_over_days TYPE NUMERIC(5,1);

CREATE VIEW public.leave_balance_overview
WITH (security_invoker = true)
AS
SELECT
  lb.id,
  lb.employee_id,
  lb.leave_type_id,
  lt.code        AS leave_type_code,
  lt.name_id     AS leave_type_name,
  lt.is_paid,
  lb.year,
  lb.entitled_days,
  lb.used_days,
  lb.carried_over_days,
  (lb.entitled_days + COALESCE(lb.carried_over_days, 0))          AS total_entitled,
  GREATEST(0, lb.entitled_days + COALESCE(lb.carried_over_days, 0) - lb.used_days) AS remaining_days
FROM public.leave_balances lb
JOIN public.leave_types lt ON lt.id = lb.leave_type_id;

REVOKE ALL ON public.leave_balance_overview FROM PUBLIC, anon;
GRANT SELECT ON public.leave_balance_overview TO authenticated;

-- --------------------------------------------------
-- Public holidays
-- --------------------------------------------------
CREATE TABLE IF NOT EXISTS public.public_holidays (
  holiday_date   DATE PRIMARY KEY,
  name           TEXT NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  is_joint_leave BOOLEAN NOT NULL DEFAULT FALSE,  -- cuti bersama
  created_by     TEXT DEFAULT auth_employee_id(),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.public_holidays ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Read public holidays"      ON public.public_holidays;
DROP POLICY IF EXISTS "HR manage public holidays" ON public.public_holidays;

CREATE POLICY "Read public holidays"
ON public.public_holidays FOR SELECT TO authenticated
USING (TRUE);

CREATE POLICY "HR manage public holidays"
ON public.public_holidays FOR ALL TO authenticated
USING (is_superadmin() OR is_hr_user())
WITH CHECK (is_superadmin() OR is_hr_user());

REVOKE ALL ON public.public_holidays FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.public_holidays TO authenticated;

-- --------------------------------------------------
-- Balance delta RPC: numeric delta, team scope, never your own balance
-- --------------------------------------------------
DROP FUNCTION IF EXISTS public.apply_leave_balance_delta(TEXT, UUID, INTEGER, INTEGER);

CREATE OR REPLACE FUNCTION public.apply_leave_balance_delta(
  p_employee_id   TEXT,
  p_leave_type_id UUID,
  p_year          INTEGER,
  p_delta         NUMERIC
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT (is_superadmin() OR is_hr_user() OR is_manager()) THEN
    RAISE EXCEPTION 'Access denied: insufficient role';
  END IF;
  IF p_employee_id = auth_employee_id() THEN
    RAISE EXCEPTION 'Access denied: you cannot change your own balance';
  END IF;
  IF NOT (is_superadmin() OR is_hr_user() OR can_access_employee(p_employee_id)) THEN
    RAISE EXCEPTION 'Access denied: employee is outside your team';
  END IF;

  INSERT INTO public.leave_balances
    (employee_id, leave_type_id, year, used_days, entitled_days, carried_over_days)
  VALUES (
    p_employee_id,
    p_leave_type_id,
    p_year,
    GREATEST(0, p_delta),
    COALESCE((SELECT default_quota_days FROM public.leave_types WHERE id = p_leave_type_id), 0),
    0
  )
  ON CONFLICT (employee_id, leave_type_id, year) DO UPDATE
    SET used_days  = GREATEST(0, leave_balances.used_days + p_delta),
        updated_at = NOW();
END;
$$;

REVOKE ALL ON FUNCTION public.apply_leave_balance_delta(TEXT, UUID, INTEGER, NUMERIC) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.apply_leave_balance_delta(TEXT, UUID, INTEGER, NUMERIC) TO authenticated;

-- --------------------------------------------------
-- Request policies
-- --------------------------------------------------
DROP POLICY IF EXISTS "Employee insert own leave" ON public.leave_requests;
CREATE POLICY "Employee insert own leave"
ON public.leave_requests FOR INSERT TO authenticated
WITH CHECK (
  (
    employee_id = auth_employee_id()
    AND status = 'pending'
    AND approver_id IS NULL
    AND decided_at IS NULL
    AND decision_note IS NULL
  )
  OR ((is_superadmin() OR is_hr_user()) AND employee_id IS DISTINCT FROM auth_employee_id())
);

DROP POLICY IF EXISTS "Manager decide team leave" ON public.leave_requests;
CREATE POLICY "Manager decide team leave"
ON public.leave_requests FOR UPDATE TO authenticated
USING (
  employee_id IS DISTINCT FROM auth_employee_id()
  AND (is_superadmin() OR is_hr_user() OR (is_manager() AND can_access_employee(employee_id)))
)
WITH CHECK (
  employee_id IS DISTINCT FROM auth_employee_id()
  AND (is_superadmin() OR is_hr_user() OR (is_manager() AND can_access_employee(employee_id)))
);

-- --------------------------------------------------
-- Rules RLS cannot express: server-side day count, immutable columns,
-- allowed status transitions.
-- --------------------------------------------------
CREATE OR REPLACE FUNCTION public.guard_leave_request()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  me    TEXT := auth_employee_id();
  admin BOOLEAN;
  days  INTEGER;
  decision_cols TEXT[] := ARRAY['status', 'approver_id', 'decided_at', 'decision_note', 'updated_at'];
BEGIN
  IF me IS NULL THEN
    RETURN NEW;  -- seeds and service jobs; API users without a profile are blocked by RLS
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.employee_id = me THEN
      IF NEW.half_day AND NEW.start_date <> NEW.end_date THEN
        RAISE EXCEPTION 'Half day leave must start and end on the same date';
      END IF;
      SELECT count(*) INTO days
      FROM generate_series(NEW.start_date::timestamp, NEW.end_date::timestamp, interval '1 day') d
      WHERE extract(isodow FROM d) < 6
        AND NOT EXISTS (SELECT 1 FROM public.public_holidays h WHERE h.holiday_date = d::date);
      IF days = 0 THEN
        RAISE EXCEPTION 'No working days in the selected date range';
      END IF;
      NEW.days_count := CASE WHEN NEW.half_day THEN 0.5 ELSE days END;
      NEW.created_by := me;
    END IF;
    RETURN NEW;
  END IF;

  IF OLD.employee_id = me THEN
    IF NOT (OLD.status = 'pending' AND NEW.status = 'cancelled'
            AND to_jsonb(NEW) - '{status,updated_at}'::TEXT[] = to_jsonb(OLD) - '{status,updated_at}'::TEXT[]) THEN
      RAISE EXCEPTION 'You can only cancel your own pending leave request';
    END IF;
    RETURN NEW;
  END IF;

  admin := is_superadmin() OR is_hr_user();

  IF NOT admin AND to_jsonb(NEW) - decision_cols <> to_jsonb(OLD) - decision_cols THEN
    RAISE EXCEPTION 'Only the decision fields of a leave request can be changed';
  END IF;

  -- Deciding twice would charge the balance twice.
  IF (OLD.status = 'cancelled' AND NEW.status <> 'cancelled')
     OR (OLD.status = NEW.status AND NEW.decided_at IS DISTINCT FROM OLD.decided_at) THEN
    RAISE EXCEPTION 'This leave request has already been decided or cancelled';
  END IF;

  IF NOT admin THEN
    IF NOT ((OLD.status = 'pending' AND NEW.status IN ('approved', 'rejected'))
            OR (OLD.status = 'approved' AND NEW.status = 'rejected')) THEN
      RAISE EXCEPTION 'This status change is not allowed';
    END IF;
    IF NEW.approver_id IS DISTINCT FROM me THEN
      RAISE EXCEPTION 'The approver must be the signed-in user';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.guard_leave_request() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS guard_leave_request ON public.leave_requests;
CREATE TRIGGER guard_leave_request
BEFORE INSERT OR UPDATE ON public.leave_requests
FOR EACH ROW EXECUTE FUNCTION public.guard_leave_request();

COMMIT;
