-- Rollback for 20270102_leave_attachment_required.sql
BEGIN;

DROP TRIGGER IF EXISTS require_leave_attachment ON public.leave_requests;
DROP FUNCTION IF EXISTS public.require_leave_attachment();

COMMIT;
