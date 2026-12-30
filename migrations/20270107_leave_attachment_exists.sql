-- ==================================================
-- A required leave attachment must be an uploaded file
-- Date: 2027-01-07
-- Requires: 20270102_leave_attachment_required.sql
--   The app uploads first, then saves the request, so the file is already
--   there. The earlier check only looked at the folder in the path.
-- Safe to re-run.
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
          OR NOT EXISTS (SELECT 1 FROM storage.objects o
                         WHERE o.bucket_id = 'leave-attachments'
                           AND o.name = NEW.attachment_storage_path)) THEN
    RAISE EXCEPTION 'This leave type needs an attachment';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.require_leave_attachment() FROM PUBLIC, anon, authenticated;

COMMIT;
