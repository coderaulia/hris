-- Restores the folder-only check from 20270102.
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

COMMIT;
