-- Rollback: remove HR read access to the employee directory
-- After rollback, HR users again see only themselves and direct reports.

BEGIN;

DROP POLICY IF EXISTS "HR read all employees" ON public.employees;

COMMIT;
