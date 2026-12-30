-- ==================================================
-- KPI approval enforced in the database
-- Date: 2026-12-31
-- Requires: 20261230_hr_edit_and_approval_rules.sql
--   While app_settings.kpi_hr_approval_required is on, a manager may only
--   submit KPI definitions and targets as pending. The browser already did
--   this; the API now refuses anything else.
-- Safe to re-run.
-- ==================================================

BEGIN;

CREATE OR REPLACE FUNCTION public.kpi_approval_applies()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.employees e
    WHERE e.employee_id = auth_employee_id() AND e.role = 'manager'
  ) AND EXISTS (
    SELECT 1 FROM public.app_settings s
    WHERE s.key = 'kpi_hr_approval_required'
      AND lower(btrim(s.value::text, ' "')) IN ('1', 'true', 'yes', 'on')
  );
$$;

-- Version rows: a manager can only add pending ones.
CREATE OR REPLACE FUNCTION public.guard_kpi_version_approval()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF kpi_approval_applies()
     AND (NEW.status <> 'pending' OR NEW.approved_by IS NOT NULL OR NEW.approved_at IS NOT NULL) THEN
    RAISE EXCEPTION 'KPI changes need HR approval. Submit them as pending.';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_kpi_approval ON public.kpi_definition_versions;
CREATE TRIGGER trg_guard_kpi_approval BEFORE INSERT OR UPDATE ON public.kpi_definition_versions
FOR EACH ROW EXECUTE FUNCTION public.guard_kpi_version_approval();

DROP TRIGGER IF EXISTS trg_guard_kpi_approval ON public.employee_kpi_target_versions;
CREATE TRIGGER trg_guard_kpi_approval BEFORE INSERT OR UPDATE ON public.employee_kpi_target_versions
FOR EACH ROW EXECUTE FUNCTION public.guard_kpi_version_approval();

-- Definitions: a manager can add a pending one, or flag an existing one as
-- pending without changing what it says.
CREATE OR REPLACE FUNCTION public.guard_kpi_definition_approval()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF NOT kpi_approval_applies() THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    -- An upsert of an existing row is judged by the UPDATE that follows.
    IF EXISTS (SELECT 1 FROM public.kpi_definitions d WHERE d.id = NEW.id) THEN
      RETURN NEW;
    END IF;
    IF NEW.approval_status <> 'pending' OR NEW.approved_by IS NOT NULL OR NEW.approved_at IS NOT NULL THEN
      RAISE EXCEPTION 'KPI changes need HR approval. Submit them as pending.';
    END IF;
  ELSIF ROW(NEW.name, NEW.description, NEW.category, NEW.target, NEW.unit, NEW.effective_period,
            NEW.is_active, NEW.latest_version_no, NEW.approved_by, NEW.approved_at)
        IS DISTINCT FROM
        ROW(OLD.name, OLD.description, OLD.category, OLD.target, OLD.unit, OLD.effective_period,
            OLD.is_active, OLD.latest_version_no, OLD.approved_by, OLD.approved_at)
     OR NEW.approval_status NOT IN ('pending', OLD.approval_status) THEN
    RAISE EXCEPTION 'KPI changes need HR approval. Submit them as pending.';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_kpi_approval ON public.kpi_definitions;
CREATE TRIGGER trg_guard_kpi_approval BEFORE INSERT OR UPDATE ON public.kpi_definitions
FOR EACH ROW EXECUTE FUNCTION public.guard_kpi_definition_approval();

-- The older per-employee target column must not be a way around it.
CREATE OR REPLACE FUNCTION public.guard_employee_kpi_targets_approval()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF coalesce(NEW.kpi_targets::jsonb, '{}'::jsonb) <> coalesce(OLD.kpi_targets::jsonb, '{}'::jsonb)
     AND kpi_approval_applies() THEN
    RAISE EXCEPTION 'KPI changes need HR approval. Submit them as pending.';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_kpi_targets_approval ON public.employees;
CREATE TRIGGER trg_guard_kpi_targets_approval BEFORE UPDATE ON public.employees
FOR EACH ROW EXECUTE FUNCTION public.guard_employee_kpi_targets_approval();

COMMIT;
