-- ==================================================
-- A manager cannot delete approved KPIs while HR approval is required
-- Date: 2027-01-06
-- Requires: 20261231_kpi_approval_guard.sql
--   Deleting a definition also deletes its results and targets. While the
--   rule is on, a manager may only remove one that was never approved.
-- Safe to re-run.
-- ==================================================

BEGIN;

CREATE OR REPLACE FUNCTION public.guard_kpi_definition_delete()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF kpi_approval_applies()
     AND (OLD.approval_status = 'approved'
          OR OLD.approved_at IS NOT NULL
          OR EXISTS (SELECT 1 FROM public.kpi_definition_versions v
                     WHERE v.kpi_definition_id = OLD.id AND v.status = 'approved')
          OR EXISTS (SELECT 1 FROM public.kpi_records r WHERE r.kpi_id = OLD.id)) THEN
    RAISE EXCEPTION 'Only HR or a Super Admin can delete an approved KPI while HR approval is required.';
  END IF;
  RETURN OLD;
END;
$$;

REVOKE ALL ON FUNCTION public.guard_kpi_definition_delete() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_guard_kpi_delete ON public.kpi_definitions;
CREATE TRIGGER trg_guard_kpi_delete BEFORE DELETE ON public.kpi_definitions
FOR EACH ROW EXECUTE FUNCTION public.guard_kpi_definition_delete();

COMMIT;
