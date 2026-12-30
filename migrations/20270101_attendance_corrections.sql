-- ==================================================
-- Attendance corrections with a required reason and history
-- Date: 2027-01-01
-- Requires: 20260615_live_attendance.sql, 20261230_hr_edit_and_approval_rules.sql
-- Direct UPDATE on attendance_records is revoked. HR and superadmins change a
-- punch through correct_attendance(), which writes the history row itself.
-- HR cannot correct their own punches.
-- Safe to re-run. Deploy with the matching app build.
-- ==================================================

BEGIN;

ALTER TABLE public.attendance_records
  ADD COLUMN IF NOT EXISTS correction_reason TEXT,
  ADD COLUMN IF NOT EXISTS corrected_at TIMESTAMPTZ;

-- No foreign key: the history stays even if the punch is deleted later.
CREATE TABLE IF NOT EXISTS public.attendance_corrections (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  record_id       UUID NOT NULL,
  employee_id     TEXT NOT NULL,
  corrected_by    TEXT NOT NULL,
  reason          TEXT NOT NULL,
  old_event_type  TEXT NOT NULL,
  new_event_type  TEXT NOT NULL,
  old_event_time  TIMESTAMPTZ NOT NULL,
  new_event_time  TIMESTAMPTZ NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_attendance_corrections_record
  ON public.attendance_corrections (record_id);

ALTER TABLE public.attendance_corrections ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Read attendance corrections" ON public.attendance_corrections;
CREATE POLICY "Read attendance corrections"
ON public.attendance_corrections FOR SELECT TO authenticated
USING (is_superadmin() OR is_hr_user() OR employee_id = auth_employee_id());

REVOKE ALL ON public.attendance_corrections FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.attendance_corrections TO authenticated;

CREATE OR REPLACE FUNCTION public.correct_attendance(
  p_record_id  UUID,
  p_event_type TEXT,
  p_event_time TIMESTAMPTZ,
  p_reason     TEXT
)
RETURNS public.attendance_records
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  me      TEXT := auth_employee_id();
  reason  TEXT := btrim(coalesce(p_reason, ''));
  before  public.attendance_records;
  after   public.attendance_records;
BEGIN
  IF me IS NULL OR NOT (is_superadmin() OR is_hr_user()) THEN
    RAISE EXCEPTION 'Access denied: only HR can correct attendance';
  END IF;
  IF length(reason) < 3 OR length(reason) > 500 THEN
    RAISE EXCEPTION 'A reason of 3 to 500 characters is required';
  END IF;
  IF p_event_type NOT IN ('clock_in', 'clock_out') THEN
    RAISE EXCEPTION 'Punch type must be clock in or clock out';
  END IF;
  IF p_event_time IS NULL OR p_event_time > now() + interval '5 minutes' THEN
    RAISE EXCEPTION 'A punch cannot be in the future';
  END IF;

  SELECT * INTO before FROM public.attendance_records WHERE id = p_record_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'That punch no longer exists';
  END IF;
  IF before.employee_id = me AND NOT is_superadmin() THEN
    RAISE EXCEPTION 'Ask another HR user to correct your own attendance';
  END IF;

  UPDATE public.attendance_records
  SET event_type = p_event_type, event_time = p_event_time,
      correction_reason = reason, corrected_by = me, corrected_at = now()
  WHERE id = p_record_id
  RETURNING * INTO after;

  INSERT INTO public.attendance_corrections
    (record_id, employee_id, corrected_by, reason,
     old_event_type, new_event_type, old_event_time, new_event_time)
  VALUES (after.id, after.employee_id, me, reason,
    before.event_type, after.event_type, before.event_time, after.event_time);

  RETURN after;
END;
$$;

REVOKE ALL ON FUNCTION public.correct_attendance(UUID, TEXT, TIMESTAMPTZ, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.correct_attendance(UUID, TEXT, TIMESTAMPTZ, TEXT) TO authenticated;

REVOKE UPDATE ON public.attendance_records FROM authenticated;

COMMIT;
