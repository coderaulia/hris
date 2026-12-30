BEGIN;

DROP TRIGGER IF EXISTS trg_guard_kpi_delete ON public.kpi_definitions;
DROP FUNCTION IF EXISTS public.guard_kpi_definition_delete();

COMMIT;
