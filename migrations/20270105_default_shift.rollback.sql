-- Rollback for 20270105_default_shift.sql
BEGIN;

DROP TRIGGER IF EXISTS keep_one_default_shift ON public.work_shifts;
DROP FUNCTION IF EXISTS public.keep_one_default_shift();
DROP INDEX IF EXISTS public.idx_work_shifts_one_default;
ALTER TABLE public.work_shifts DROP COLUMN IF EXISTS is_default;

COMMIT;
