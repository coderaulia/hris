-- ==================================================
-- HR document template version history
-- Date: 2027-01-03
-- Requires: 20260417_hr_documents_foundation.sql
-- Every content change keeps the replaced version. Rows are written by the
-- trigger only, and go away with their template.
-- Safe to re-run.
-- ==================================================

BEGIN;

CREATE TABLE IF NOT EXISTS public.hr_document_template_history (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  template_id    UUID NOT NULL REFERENCES public.hr_document_templates(id) ON DELETE CASCADE,
  template_name  TEXT NOT NULL,
  header_json    JSONB NOT NULL,
  body_json      JSONB NOT NULL,
  body_markup    TEXT,
  replaced_by    TEXT,
  replaced_at    TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

CREATE INDEX IF NOT EXISTS idx_hr_document_template_history_template
  ON public.hr_document_template_history (template_id, replaced_at DESC);

ALTER TABLE public.hr_document_template_history ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Read HR template history" ON public.hr_document_template_history;
CREATE POLICY "Read HR template history"
ON public.hr_document_template_history FOR SELECT TO authenticated
USING (is_superadmin() OR is_hr_user());

REVOKE ALL ON public.hr_document_template_history FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.hr_document_template_history TO authenticated;

CREATE OR REPLACE FUNCTION public.keep_hr_template_version()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF (NEW.template_name, NEW.header_json, NEW.body_json, NEW.body_markup)
     IS DISTINCT FROM (OLD.template_name, OLD.header_json, OLD.body_json, OLD.body_markup) THEN
    INSERT INTO public.hr_document_template_history
      (template_id, template_name, header_json, body_json, body_markup, replaced_by)
    VALUES
      (OLD.id, OLD.template_name, OLD.header_json, OLD.body_json, OLD.body_markup, auth_employee_id());
  END IF;
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.keep_hr_template_version() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS keep_hr_template_version ON public.hr_document_templates;
CREATE TRIGGER keep_hr_template_version
AFTER UPDATE ON public.hr_document_templates
FOR EACH ROW EXECUTE FUNCTION public.keep_hr_template_version();

COMMIT;
