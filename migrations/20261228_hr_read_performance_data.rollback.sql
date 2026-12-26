-- Rollback: remove HR read-only policies on performance data

BEGIN;

DROP POLICY IF EXISTS "HR read all kpi records" ON public.kpi_records;
DROP POLICY IF EXISTS "HR read all employee performance scores" ON public.employee_performance_scores;
DROP POLICY IF EXISTS "HR read all employee assessments" ON public.employee_assessments;
DROP POLICY IF EXISTS "HR read all employee assessment scores" ON public.employee_assessment_scores;
DROP POLICY IF EXISTS "HR read all employee assessment history" ON public.employee_assessment_history;
DROP POLICY IF EXISTS "HR read all employee training records" ON public.employee_training_records;
DROP POLICY IF EXISTS "HR read all PIP plans" ON public.pip_plans;
DROP POLICY IF EXISTS "HR read all PIP actions" ON public.pip_actions;
DROP POLICY IF EXISTS "HR read all activity logs" ON public.admin_activity_log;
DROP POLICY IF EXISTS "HR read all employee KPI target versions" ON public.employee_kpi_target_versions;

COMMIT;
