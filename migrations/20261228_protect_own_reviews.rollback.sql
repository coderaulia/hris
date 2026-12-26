BEGIN;

DO $$
DECLARE
  t TEXT;
  op TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['probation_reviews', 'pip_plans', 'probation_qualitative_items',
                           'probation_monthly_scores', 'probation_attendance_records', 'pip_actions'] LOOP
    FOREACH op IN ARRAY ARRAY['insert', 'update', 'delete'] LOOP
      EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', 'No own ' || op, t);
    END LOOP;
  END LOOP;
END $$;

DROP FUNCTION IF EXISTS public.can_write_review_of(TEXT);

COMMIT;
