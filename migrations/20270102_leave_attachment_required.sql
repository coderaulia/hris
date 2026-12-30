-- ==================================================
-- Leave types that need an attachment cannot be submitted without one
-- Date: 2027-01-02
-- Requires: 20261228_leave_half_day_holidays.sql
-- Uses leave_types.requires_attachment. Existing requests are untouched and
-- can still be decided. The file must sit in the employee's own folder.
-- Safe to re-run. Deploy with the matching app build.
-- ==================================================

BEGIN;

CREATE OR REPLACE FUNCTION public.require_leave_attachment()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  folder TEXT := NEW.employee_id || '/';
BEGIN
  IF auth_employee_id() IS NULL THEN
    RETURN NEW;  -- seeds and service jobs
  END IF;
  IF EXISTS (SELECT 1 FROM public.leave_types WHERE id = NEW.leave_type_id AND requires_attachment)
     AND (NEW.attachment_storage_path IS NULL
          OR left(NEW.attachment_storage_path, length(folder)) <> folder
          OR length(NEW.attachment_storage_path) <= length(folder)) THEN
    RAISE EXCEPTION 'This leave type needs an attachment';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.require_leave_attachment() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS require_leave_attachment ON public.leave_requests;
CREATE TRIGGER require_leave_attachment
BEFORE INSERT OR UPDATE OF leave_type_id, attachment_storage_path ON public.leave_requests
FOR EACH ROW EXECUTE FUNCTION public.require_leave_attachment();

COMMIT;
