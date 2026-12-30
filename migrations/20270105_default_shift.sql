-- ==================================================
-- One work shift can be the default for unassigned weekdays
-- Date: 2027-01-05
-- Requires: 20261228_overtime_shifts.sql
-- Sets the start time and grace used for late flags and late counts.
-- Safe to re-run. Deploy with the matching app build.
-- ==================================================

BEGIN;

ALTER TABLE public.work_shifts
  ADD COLUMN IF NOT EXISTS is_default BOOLEAN NOT NULL DEFAULT FALSE;

CREATE UNIQUE INDEX IF NOT EXISTS idx_work_shifts_one_default
  ON public.work_shifts (is_default) WHERE is_default;

-- Choosing a new default clears the old one. Runs as the caller, so the
-- work_shifts policies still decide who may do it.
CREATE OR REPLACE FUNCTION public.keep_one_default_shift()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  UPDATE public.work_shifts SET is_default = FALSE
    WHERE is_default AND id <> NEW.id;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS keep_one_default_shift ON public.work_shifts;
CREATE TRIGGER keep_one_default_shift
  BEFORE INSERT OR UPDATE OF is_default ON public.work_shifts
  FOR EACH ROW WHEN (NEW.is_default)
  EXECUTE FUNCTION public.keep_one_default_shift();

COMMIT;
