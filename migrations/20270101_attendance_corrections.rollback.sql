-- Rollback for 20270101_attendance_corrections.sql
-- Drops the correction history. Export attendance_corrections first if needed.
BEGIN;

GRANT UPDATE ON public.attendance_records TO authenticated;
DROP FUNCTION IF EXISTS public.correct_attendance(UUID, TEXT, TIMESTAMPTZ, TEXT);
DROP TABLE IF EXISTS public.attendance_corrections;
ALTER TABLE public.attendance_records
  DROP COLUMN IF EXISTS correction_reason,
  DROP COLUMN IF EXISTS corrected_at;

COMMIT;
