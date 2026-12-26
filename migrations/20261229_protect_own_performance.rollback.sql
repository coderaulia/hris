BEGIN;

DO $$
DECLARE
  t TEXT;
  op TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['kpi_records', 'employee_performance_scores', 'employee_assessments',
                           'employee_assessment_scores', 'employee_assessment_history',
                           'employee_training_records', 'employee_kpi_target_versions'] LOOP
    FOREACH op IN ARRAY ARRAY['insert', 'update', 'delete'] LOOP
      EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', 'No own ' || op, t);
    END LOOP;
  END LOOP;
END $$;

DROP TRIGGER IF EXISTS trg_stamp_own_kpi_record ON public.kpi_records;
DROP TRIGGER IF EXISTS trg_score_own_kpi_record ON public.kpi_records;
DROP FUNCTION IF EXISTS public.stamp_own_kpi_record();
DROP FUNCTION IF EXISTS public.score_own_kpi_record();
DROP FUNCTION IF EXISTS public.recompute_kpi_score(TEXT, TEXT);

-- Pending requests would violate the older constraint; store them as before.
UPDATE public.employee_training_records SET status = 'ongoing' WHERE status = 'pending';
ALTER TABLE public.employee_training_records DROP CONSTRAINT IF EXISTS employee_training_records_status_check;
ALTER TABLE public.employee_training_records ADD CONSTRAINT employee_training_records_status_check
  CHECK (status IN ('planned', 'ongoing', 'completed', 'approved'));

CREATE OR REPLACE FUNCTION public.guard_employee_sensitive_update()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF NOT is_superadmin() THEN
    IF NEW.role IS DISTINCT FROM OLD.role
       OR NEW.department IS DISTINCT FROM OLD.department
       OR NEW.manager_id IS DISTINCT FROM OLD.manager_id
       OR NEW.auth_email IS DISTINCT FROM OLD.auth_email
       OR NEW.auth_id IS DISTINCT FROM OLD.auth_id THEN
      RAISE EXCEPTION 'Access denied: sensitive employee fields are superadmin-only.';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

COMMIT;
