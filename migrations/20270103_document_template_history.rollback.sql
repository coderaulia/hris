-- Rollback for 20270103_document_template_history.sql
-- Drops the stored versions. Templates themselves are unchanged.
BEGIN;

DROP TRIGGER IF EXISTS keep_hr_template_version ON public.hr_document_templates;
DROP FUNCTION IF EXISTS public.keep_hr_template_version();
DROP TABLE IF EXISTS public.hr_document_template_history;

COMMIT;
