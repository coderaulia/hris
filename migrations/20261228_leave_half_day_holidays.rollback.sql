-- Rollback: leave half days, public holidays, approval hardening
-- WARNING: drops public_holidays; fractional day values are rounded up.

BEGIN;

DROP TRIGGER IF EXISTS guard_leave_request ON public.leave_requests;
DROP FUNCTION IF EXISTS public.guard_leave_request();

DROP VIEW IF EXISTS public.leave_balance_overview;

ALTER TABLE public.leave_requests
  ALTER COLUMN days_count TYPE INTEGER USING ceil(days_count)::INTEGER;

ALTER TABLE public.leave_balances
  ALTER COLUMN entitled_days     TYPE INTEGER USING ceil(entitled_days)::INTEGER,
  ALTER COLUMN used_days         TYPE INTEGER USING ceil(used_days)::INTEGER,
  ALTER COLUMN carried_over_days TYPE INTEGER USING ceil(carried_over_days)::INTEGER;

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

GRANT SELECT ON public.leave_balance_overview TO authenticated;

DROP TABLE IF EXISTS public.public_holidays;

DROP FUNCTION IF EXISTS public.apply_leave_balance_delta(TEXT, UUID, INTEGER, NUMERIC);

CREATE OR REPLACE FUNCTION public.apply_leave_balance_delta(
  p_employee_id   TEXT,
  p_leave_type_id UUID,
  p_year          INTEGER,
  p_delta         INTEGER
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

GRANT EXECUTE ON FUNCTION public.apply_leave_balance_delta TO authenticated;

DROP POLICY IF EXISTS "Employee insert own leave" ON public.leave_requests;
CREATE POLICY "Employee insert own leave"
ON public.leave_requests FOR INSERT TO authenticated
WITH CHECK (
  is_superadmin()
  OR is_hr_user()
  OR employee_id = auth_employee_id()
);

DROP POLICY IF EXISTS "Manager decide team leave" ON public.leave_requests;
CREATE POLICY "Manager decide team leave"
ON public.leave_requests FOR UPDATE TO authenticated
USING (
  is_superadmin()
  OR is_hr_user()
  OR (
    is_manager()
    AND EXISTS (
      SELECT 1
      FROM public.employees e
      WHERE e.employee_id = leave_requests.employee_id
        AND (
          e.manager_id = auth_employee_id()
          OR e.department = auth_department()
        )
    )
  )
)
WITH CHECK (
  is_superadmin()
  OR is_hr_user()
  OR is_manager()
);

COMMIT;
