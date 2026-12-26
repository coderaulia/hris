-- ==================================================
-- HR read access to performance data
-- Date: 2026-12-27
-- Purpose:
-- These SELECT policies did not cover is_hr_user(), so HR saw only own and
-- direct-report rows. Read-only policies; write rules are unchanged.
-- (employee_kpi_target_versions already covered role 'hr' but not staff whom
-- is_hr_user() recognises by department. kpi_definition_versions is public.)
-- Safe to re-run.
-- ==================================================

BEGIN;

DROP POLICY IF EXISTS "HR read all kpi records" ON public.kpi_records;
CREATE POLICY "HR read all kpi records" ON public.kpi_records
FOR SELECT TO authenticated
USING (is_hr_user());

DROP POLICY IF EXISTS "HR read all employee performance scores" ON public.employee_performance_scores;
CREATE POLICY "HR read all employee performance scores" ON public.employee_performance_scores
FOR SELECT TO authenticated
USING (is_hr_user());

DROP POLICY IF EXISTS "HR read all employee assessments" ON public.employee_assessments;
CREATE POLICY "HR read all employee assessments" ON public.employee_assessments
FOR SELECT TO authenticated
USING (is_hr_user());

DROP POLICY IF EXISTS "HR read all employee assessment scores" ON public.employee_assessment_scores;
CREATE POLICY "HR read all employee assessment scores" ON public.employee_assessment_scores
FOR SELECT TO authenticated
USING (is_hr_user());

DROP POLICY IF EXISTS "HR read all employee assessment history" ON public.employee_assessment_history;
CREATE POLICY "HR read all employee assessment history" ON public.employee_assessment_history
FOR SELECT TO authenticated
USING (is_hr_user());

DROP POLICY IF EXISTS "HR read all employee training records" ON public.employee_training_records;
CREATE POLICY "HR read all employee training records" ON public.employee_training_records
FOR SELECT TO authenticated
USING (is_hr_user());

DROP POLICY IF EXISTS "HR read all PIP plans" ON public.pip_plans;
CREATE POLICY "HR read all PIP plans" ON public.pip_plans
FOR SELECT TO authenticated
USING (is_hr_user());

DROP POLICY IF EXISTS "HR read all PIP actions" ON public.pip_actions;
CREATE POLICY "HR read all PIP actions" ON public.pip_actions
FOR SELECT TO authenticated
USING (is_hr_user());

DROP POLICY IF EXISTS "HR read all activity logs" ON public.admin_activity_log;
CREATE POLICY "HR read all activity logs" ON public.admin_activity_log
FOR SELECT TO authenticated
USING (is_hr_user());

DROP POLICY IF EXISTS "HR read all employee KPI target versions" ON public.employee_kpi_target_versions;
CREATE POLICY "HR read all employee KPI target versions" ON public.employee_kpi_target_versions
FOR SELECT TO authenticated
USING (is_hr_user());

COMMIT;
