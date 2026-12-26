-- ==================================================
-- Protect probation and PIP records from their own subject
-- Date: 2026-12-28
-- Purpose:
-- The "FOR ALL ... can_access_employee()" policies also match the employee's
-- own rows, so anyone could change their own probation decision, monthly
-- scores or improvement plan through the API. These restrictive policies keep
-- read access and block writes to one's own records (superadmin excepted).
-- Safe to re-run.
-- ==================================================

BEGIN;

CREATE OR REPLACE FUNCTION public.can_write_review_of(p_employee_id TEXT)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT is_superadmin() OR p_employee_id IS DISTINCT FROM auth_employee_id();
$$;

REVOKE ALL ON FUNCTION public.can_write_review_of(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_write_review_of(TEXT) TO authenticated;

DO $$
DECLARE
  t RECORD;
  op TEXT;
  clause TEXT;
BEGIN
  FOR t IN
    SELECT * FROM (VALUES
      ('probation_reviews',            'can_write_review_of(employee_id)'),
      ('pip_plans',                    'can_write_review_of(employee_id)'),
      ('probation_qualitative_items',  'EXISTS (SELECT 1 FROM public.probation_reviews r WHERE r.id = probation_review_id AND can_write_review_of(r.employee_id))'),
      ('probation_monthly_scores',     'EXISTS (SELECT 1 FROM public.probation_reviews r WHERE r.id = probation_review_id AND can_write_review_of(r.employee_id))'),
      ('probation_attendance_records', 'EXISTS (SELECT 1 FROM public.probation_reviews r WHERE r.id = probation_review_id AND can_write_review_of(r.employee_id))'),
      ('pip_actions',                  'EXISTS (SELECT 1 FROM public.pip_plans p WHERE p.id = pip_plan_id AND can_write_review_of(p.employee_id))')
    ) AS v(table_name, rule)
  LOOP
    FOREACH op IN ARRAY ARRAY['INSERT', 'UPDATE', 'DELETE'] LOOP
      clause := CASE op
        WHEN 'INSERT' THEN format('WITH CHECK (%s)', t.rule)
        WHEN 'UPDATE' THEN format('USING (%s) WITH CHECK (%s)', t.rule, t.rule)
        ELSE format('USING (%s)', t.rule)
      END;
      EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', 'No own ' || lower(op), t.table_name);
      EXECUTE format('CREATE POLICY %I ON public.%I AS RESTRICTIVE FOR %s TO authenticated %s',
        'No own ' || lower(op), t.table_name, op, clause);
    END LOOP;
  END LOOP;
END $$;

COMMIT;
