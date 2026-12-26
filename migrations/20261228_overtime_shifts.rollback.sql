-- Rollback for 20261227_overtime_shifts.sql. Removes overtime and shift data.

BEGIN;

DROP TABLE IF EXISTS public.overtime_requests;
DROP TABLE IF EXISTS public.shift_assignments;
DROP TABLE IF EXISTS public.work_shifts;

DROP FUNCTION IF EXISTS public.ot_notify_overtime();
DROP FUNCTION IF EXISTS public.ot_guard_overtime();
DROP FUNCTION IF EXISTS public.ot_stamp_shift_assignment();
DROP FUNCTION IF EXISTS public.ot_is_team_member(TEXT);

COMMIT;
