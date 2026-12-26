-- Rollback for 20261227_approval_notifications.sql. Existing notification rows are kept.
BEGIN;

DROP TRIGGER IF EXISTS approvals_notify_leave ON public.leave_requests;
DROP TRIGGER IF EXISTS approvals_notify_kpi_definition ON public.kpi_definition_versions;
DROP TRIGGER IF EXISTS approvals_notify_kpi_target ON public.employee_kpi_target_versions;
DROP TRIGGER IF EXISTS approvals_notify_headcount ON public.headcount_requests;
DROP TRIGGER IF EXISTS approvals_notify_probation ON public.probation_reviews;
DROP TRIGGER IF EXISTS approvals_notify_pip ON public.pip_plans;
DROP TRIGGER IF EXISTS approvals_notify_signature ON public.document_signature_requests;

DROP FUNCTION IF EXISTS public.approvals_on_leave_request();
DROP FUNCTION IF EXISTS public.approvals_on_kpi_version();
DROP FUNCTION IF EXISTS public.approvals_on_headcount_request();
DROP FUNCTION IF EXISTS public.approvals_on_probation_review();
DROP FUNCTION IF EXISTS public.approvals_on_pip_plan();
DROP FUNCTION IF EXISTS public.approvals_on_signature_request();
DROP FUNCTION IF EXISTS public.approvals_notify_hr(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT);
DROP FUNCTION IF EXISTS public.approvals_notify(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT);
DROP FUNCTION IF EXISTS public.approvals_employee_name(TEXT);

COMMIT;
