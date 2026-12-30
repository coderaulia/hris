BEGIN;

DROP TRIGGER IF EXISTS trg_guard_kpi_approval ON public.kpi_definition_versions;
DROP TRIGGER IF EXISTS trg_guard_kpi_approval ON public.employee_kpi_target_versions;
DROP TRIGGER IF EXISTS trg_guard_kpi_approval ON public.kpi_definitions;
DROP TRIGGER IF EXISTS trg_guard_kpi_targets_approval ON public.employees;
DROP FUNCTION IF EXISTS public.guard_kpi_version_approval();
DROP FUNCTION IF EXISTS public.guard_kpi_definition_approval();
DROP FUNCTION IF EXISTS public.guard_employee_kpi_targets_approval();
DROP FUNCTION IF EXISTS public.kpi_approval_applies();

COMMIT;
