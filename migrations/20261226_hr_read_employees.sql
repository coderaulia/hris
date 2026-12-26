-- ==================================================
-- HR read access to the employee directory
-- Date: 2026-12-26
-- Purpose:
-- The employees SELECT policies covered superadmin, director, manager, and
-- self, but not HR, so HR users only saw themselves and direct reports.
-- Adds a read-only policy. Insert, update, and delete rules are unchanged.
-- Matches HR scope in the Laravel EmployeeScopeService.
-- Safe to re-run.
-- ==================================================

BEGIN;

DROP POLICY IF EXISTS "HR read all employees" ON public.employees;

CREATE POLICY "HR read all employees" ON public.employees
FOR SELECT TO authenticated
USING (is_hr_user());

COMMIT;
