-- ==================================================
-- HR profile edits, self-approval, and leave balances
-- Date: 2026-12-30
-- Requires: 20261229_protect_own_performance.sql
--   HR (role 'hr') may update employee rows except superadmins. The
--   guard_employee_sensitive_update() trigger still protects role,
--   department, manager, and login fields.
--   Nobody except a superadmin approves a KPI or headcount request they made.
--   Leave balances follow leave request decisions inside the database, so
--   apply_leave_balance_delta() is no longer callable from the API.
--   Nobody except a superadmin edits their own leave balance.
-- Safe to re-run. Deploy with the matching app build.
-- ==================================================

BEGIN;

DROP POLICY IF EXISTS "HR update employees" ON public.employees;
CREATE POLICY "HR update employees" ON public.employees FOR UPDATE TO authenticated
USING (role <> 'superadmin' AND EXISTS (
  SELECT 1 FROM public.employees me WHERE me.employee_id = auth_employee_id() AND me.role = 'hr'
))
WITH CHECK (role <> 'superadmin');

-- --------------------------------------------------
-- No self-approval
-- --------------------------------------------------
CREATE OR REPLACE FUNCTION public.block_self_approval()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  me TEXT := auth_employee_id();
BEGIN
  IF me IS NULL OR is_superadmin() THEN
    RETURN NEW;
  END IF;
  IF NEW.requested_by IS DISTINCT FROM OLD.requested_by THEN
    RAISE EXCEPTION 'The requester of a request cannot be changed.';
  END IF;
  IF OLD.requested_by = me
     AND to_jsonb(NEW) ->> TG_ARGV[0] = 'approved'
     AND to_jsonb(OLD) ->> TG_ARGV[0] IS DISTINCT FROM 'approved' THEN
    RAISE EXCEPTION 'You cannot approve your own request.';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_block_self_approval ON public.kpi_definition_versions;
CREATE TRIGGER trg_block_self_approval BEFORE UPDATE ON public.kpi_definition_versions
FOR EACH ROW EXECUTE FUNCTION public.block_self_approval('status');

DROP TRIGGER IF EXISTS trg_block_self_approval ON public.employee_kpi_target_versions;
CREATE TRIGGER trg_block_self_approval BEFORE UPDATE ON public.employee_kpi_target_versions
FOR EACH ROW EXECUTE FUNCTION public.block_self_approval('status');

DROP TRIGGER IF EXISTS trg_block_self_approval ON public.headcount_requests;
CREATE TRIGGER trg_block_self_approval BEFORE UPDATE ON public.headcount_requests
FOR EACH ROW EXECUTE FUNCTION public.block_self_approval('approval_status');

-- --------------------------------------------------
-- Leave balances
-- --------------------------------------------------
CREATE OR REPLACE FUNCTION public.charge_leave_balance(
  p_employee_id TEXT, p_leave_type_id UUID, p_year INTEGER, p_delta NUMERIC
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_quota NUMERIC;
BEGIN
  SELECT default_quota_days INTO v_quota FROM public.leave_types WHERE id = p_leave_type_id;
  IF coalesce(v_quota, 0) = 0 OR p_delta = 0 THEN
    RETURN;  -- leave types without a quota keep no balance
  END IF;
  INSERT INTO public.leave_balances
    (employee_id, leave_type_id, year, used_days, entitled_days, carried_over_days)
  VALUES (p_employee_id, p_leave_type_id, p_year, GREATEST(0, p_delta), v_quota, 0)
  ON CONFLICT (employee_id, leave_type_id, year) DO UPDATE
    SET used_days = GREATEST(0, leave_balances.used_days + p_delta),
        updated_at = NOW();
END;
$$;

CREATE OR REPLACE FUNCTION public.sync_leave_balance()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth_employee_id() IS NULL THEN
    RETURN NULL;  -- seeds and service jobs set balances themselves
  END IF;
  IF TG_OP <> 'INSERT' AND OLD.status = 'approved' THEN
    PERFORM charge_leave_balance(OLD.employee_id, OLD.leave_type_id,
      extract(year FROM OLD.start_date)::int, -OLD.days_count);
  END IF;
  IF TG_OP <> 'DELETE' AND NEW.status = 'approved' THEN
    PERFORM charge_leave_balance(NEW.employee_id, NEW.leave_type_id,
      extract(year FROM NEW.start_date)::int, NEW.days_count);
  END IF;
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.block_self_approval(), public.sync_leave_balance(),
  public.charge_leave_balance(TEXT, UUID, INTEGER, NUMERIC) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.apply_leave_balance_delta(TEXT, UUID, INTEGER, NUMERIC)
  FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_sync_leave_balance ON public.leave_requests;
CREATE TRIGGER trg_sync_leave_balance AFTER INSERT OR UPDATE OR DELETE ON public.leave_requests
FOR EACH ROW EXECUTE FUNCTION public.sync_leave_balance();

DROP POLICY IF EXISTS "No own delete" ON public.leave_requests;
CREATE POLICY "No own delete" ON public.leave_requests AS RESTRICTIVE FOR DELETE TO authenticated
USING (can_write_review_of(employee_id));

DROP POLICY IF EXISTS "No own insert" ON public.leave_balances;
CREATE POLICY "No own insert" ON public.leave_balances AS RESTRICTIVE FOR INSERT TO authenticated
WITH CHECK (can_write_review_of(employee_id));
DROP POLICY IF EXISTS "No own update" ON public.leave_balances;
CREATE POLICY "No own update" ON public.leave_balances AS RESTRICTIVE FOR UPDATE TO authenticated
USING (can_write_review_of(employee_id)) WITH CHECK (can_write_review_of(employee_id));
DROP POLICY IF EXISTS "No own delete" ON public.leave_balances;
CREATE POLICY "No own delete" ON public.leave_balances AS RESTRICTIVE FOR DELETE TO authenticated
USING (can_write_review_of(employee_id));

COMMIT;
