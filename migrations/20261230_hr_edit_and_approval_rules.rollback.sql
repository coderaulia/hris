BEGIN;

DROP POLICY IF EXISTS "HR update employees" ON public.employees;

DROP TRIGGER IF EXISTS trg_block_self_approval ON public.kpi_definition_versions;
DROP TRIGGER IF EXISTS trg_block_self_approval ON public.employee_kpi_target_versions;
DROP TRIGGER IF EXISTS trg_block_self_approval ON public.headcount_requests;
DROP TRIGGER IF EXISTS trg_sync_leave_balance ON public.leave_requests;
DROP FUNCTION IF EXISTS public.block_self_approval();
DROP FUNCTION IF EXISTS public.sync_leave_balance();
DROP FUNCTION IF EXISTS public.charge_leave_balance(TEXT, UUID, INTEGER, NUMERIC);
GRANT EXECUTE ON FUNCTION public.apply_leave_balance_delta(TEXT, UUID, INTEGER, NUMERIC) TO authenticated;

DROP POLICY IF EXISTS "No own delete" ON public.leave_requests;
DROP POLICY IF EXISTS "No own insert" ON public.leave_balances;
DROP POLICY IF EXISTS "No own update" ON public.leave_balances;
DROP POLICY IF EXISTS "No own delete" ON public.leave_balances;

COMMIT;
