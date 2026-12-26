-- ==================================================
-- In-app notifications for approval events
-- Date: 2026-12-27
-- Purpose:
-- AFTER triggers on existing tables that call notify_employee() (see
-- 20261227_notifications_core.sql). The acting user is never notified.
-- Writes without a signed-in user (seeds, maintenance scripts) notify nobody.
-- A notification failure never blocks the business write.
-- Safe to re-run.
-- ==================================================

BEGIN;

-- One recipient, unless that recipient performed the action.
CREATE OR REPLACE FUNCTION public.approvals_notify(
  p_recipient TEXT, p_kind TEXT, p_title TEXT, p_body TEXT, p_view TEXT, p_id TEXT, p_dedupe TEXT
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF p_recipient IS DISTINCT FROM auth_employee_id() THEN
    PERFORM public.notify_employee(p_recipient, p_kind, p_title, p_body, p_view, p_id, p_dedupe);
  END IF;
END;
$$;

-- Every HR user; superadmins when there is no HR user.
CREATE OR REPLACE FUNCTION public.approvals_notify_hr(
  p_kind TEXT, p_title TEXT, p_body TEXT, p_view TEXT, p_id TEXT, p_dedupe TEXT
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  PERFORM public.approvals_notify(e.employee_id, p_kind, p_title, p_body, p_view, p_id, p_dedupe)
  FROM public.employees e
  WHERE e.role = 'hr'
     OR (e.role = 'superadmin' AND NOT EXISTS (SELECT 1 FROM public.employees h WHERE h.role = 'hr'));
END;
$$;

CREATE OR REPLACE FUNCTION public.approvals_employee_name(p_id TEXT)
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT coalesce((SELECT name FROM public.employees WHERE employee_id = p_id), 'An employee');
$$;

CREATE OR REPLACE FUNCTION public.approvals_on_leave_request()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_manager TEXT;
  v_manager_role TEXT;
  v_range TEXT;
  v_body TEXT;
BEGIN
  IF auth.uid() IS NULL THEN RETURN NULL; END IF;
  BEGIN
    v_range := to_char(NEW.start_date, 'DD Mon YYYY') || ' to ' || to_char(NEW.end_date, 'DD Mon YYYY');
    IF TG_OP = 'INSERT' AND NEW.status = 'pending' THEN
      SELECT m.employee_id, m.role INTO v_manager, v_manager_role
      FROM public.employees e
      JOIN public.employees m ON m.employee_id = e.manager_id
      WHERE e.employee_id = NEW.employee_id AND m.employee_id <> e.employee_id;
      v_body := approvals_employee_name(NEW.employee_id) || ' requested leave from ' || v_range || '.';
      IF v_manager IS NOT NULL THEN
        PERFORM approvals_notify(v_manager, 'leave', 'Leave request to review', v_body,
          'records-approvals', NEW.id::text, 'leave:' || NEW.id || ':pending');
      END IF;
      -- Directors and other non-manager roles cannot decide leave, so HR must hear of it too.
      IF v_manager IS NULL OR v_manager_role NOT IN ('manager', 'superadmin', 'hr') THEN
        PERFORM approvals_notify_hr('leave', 'Leave request to review', v_body,
          'records-approvals', NEW.id::text, 'leave:' || NEW.id || ':pending');
      END IF;
    ELSIF TG_OP = 'UPDATE' AND NEW.status IN ('approved', 'rejected') AND NEW.status IS DISTINCT FROM OLD.status THEN
      PERFORM approvals_notify(NEW.employee_id, 'leave', 'Leave request ' || NEW.status,
        'Your leave from ' || v_range || ' was ' || NEW.status || '.',
        'records-leave', NEW.id::text, 'leave:' || NEW.id || ':' || NEW.status);
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING '[approvals] leave notification failed: %', SQLERRM;
  END;
  RETURN NULL;
END;
$$;

-- Shared by both KPI version tables. A batch of targets shares requested_at,
-- so HR gets one notification per employee and period, not one per KPI.
CREATE OR REPLACE FUNCTION public.approvals_on_kpi_version()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_row JSONB := to_jsonb(NEW);
  v_label TEXT;
  v_key TEXT;
BEGIN
  IF auth.uid() IS NULL THEN RETURN NULL; END IF;
  BEGIN
    v_label := CASE TG_TABLE_NAME WHEN 'kpi_definition_versions' THEN 'KPI definition' ELSE 'KPI target' END;
    IF TG_OP = 'INSERT' AND NEW.status = 'pending' THEN
      v_key := CASE TG_TABLE_NAME
        WHEN 'kpi_definition_versions' THEN 'kpi-def:' || (v_row ->> 'id')
        ELSE 'kpi-target:' || (v_row ->> 'employee_id') || ':' || (v_row ->> 'effective_period') || ':' || (v_row ->> 'requested_at')
      END || ':pending';
      PERFORM approvals_notify_hr('kpi', v_label || ' to review',
        approvals_employee_name(NEW.requested_by) || ' submitted a change for ' || (v_row ->> 'effective_period') || '.',
        'records-approvals', NEW.id::text, v_key);
    ELSIF TG_OP = 'UPDATE' AND NEW.status IN ('approved', 'rejected') AND NEW.status IS DISTINCT FROM OLD.status THEN
      PERFORM approvals_notify(NEW.requested_by, 'kpi', v_label || ' ' || NEW.status,
        'Your change for ' || (v_row ->> 'effective_period') || ' was ' || NEW.status || '.',
        'records-kpi', NEW.id::text, 'kpi:' || NEW.id || ':' || NEW.status);
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING '[approvals] kpi notification failed: %', SQLERRM;
  END;
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.approvals_on_headcount_request()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NULL THEN RETURN NULL; END IF;
  BEGIN
    IF TG_OP = 'INSERT' AND NEW.approval_status = 'pending' THEN
      PERFORM approvals_notify_hr('headcount', 'Headcount request to review',
        approvals_employee_name(NEW.requested_by) || ' requested ' || NEW.requested_count || ' x ' || NEW.position || ' (' || NEW.department || ').',
        'records-approvals', NEW.id::text, 'headcount:' || NEW.id || ':pending');
    ELSIF TG_OP = 'UPDATE' AND NEW.approval_status IN ('approved', 'rejected') AND NEW.approval_status IS DISTINCT FROM OLD.approval_status THEN
      PERFORM approvals_notify(NEW.requested_by, 'headcount', 'Headcount request ' || NEW.approval_status,
        'Your request for ' || NEW.position || ' (' || NEW.department || ') was ' || NEW.approval_status || '.',
        'nav-employees', NEW.id::text, 'headcount:' || NEW.id || ':' || NEW.approval_status);
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING '[approvals] headcount notification failed: %', SQLERRM;
  END;
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.approvals_on_probation_review()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_manager TEXT;
  v_key TEXT;
BEGIN
  IF auth.uid() IS NULL THEN RETURN NULL; END IF;
  BEGIN
    IF NEW.decision IN ('pass', 'extend', 'fail') AND (TG_OP = 'INSERT' OR NEW.decision IS DISTINCT FROM OLD.decision) THEN
      v_key := 'probation:' || NEW.id || ':' || NEW.decision;
      SELECT manager_id INTO v_manager FROM public.employees WHERE employee_id = NEW.employee_id;
      PERFORM approvals_notify(v_manager, 'probation', 'Probation review decided',
        'A decision was recorded for ' || approvals_employee_name(NEW.employee_id) || '.',
        'records-probation', NEW.id::text, v_key);
      PERFORM approvals_notify(NEW.employee_id, 'probation', 'Probation review decided',
        'A decision was recorded on your probation review.', 'records-probation', NEW.id::text, v_key);
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING '[approvals] probation notification failed: %', SQLERRM;
  END;
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.approvals_on_pip_plan()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NULL THEN RETURN NULL; END IF;
  BEGIN
    PERFORM approvals_notify(NEW.employee_id, 'pip', 'Improvement plan created',
      'A performance improvement plan was opened for you.', 'records-probation', NEW.id::text, 'pip:' || NEW.id);
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING '[approvals] pip notification failed: %', SQLERRM;
  END;
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.approvals_on_signature_request()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NULL THEN RETURN NULL; END IF;
  BEGIN
    IF NEW.status = 'pending' THEN
      PERFORM approvals_notify(NEW.signer_employee_id, 'signature', 'Document to sign',
        'A document is waiting for your signature.', 'records-signatures', NEW.id::text, 'signature:' || NEW.id);
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING '[approvals] signature notification failed: %', SQLERRM;
  END;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS approvals_notify_leave ON public.leave_requests;
CREATE TRIGGER approvals_notify_leave AFTER INSERT OR UPDATE OF status ON public.leave_requests
FOR EACH ROW EXECUTE FUNCTION public.approvals_on_leave_request();

DROP TRIGGER IF EXISTS approvals_notify_kpi_definition ON public.kpi_definition_versions;
CREATE TRIGGER approvals_notify_kpi_definition AFTER INSERT OR UPDATE OF status ON public.kpi_definition_versions
FOR EACH ROW EXECUTE FUNCTION public.approvals_on_kpi_version();

DROP TRIGGER IF EXISTS approvals_notify_kpi_target ON public.employee_kpi_target_versions;
CREATE TRIGGER approvals_notify_kpi_target AFTER INSERT OR UPDATE OF status ON public.employee_kpi_target_versions
FOR EACH ROW EXECUTE FUNCTION public.approvals_on_kpi_version();

DROP TRIGGER IF EXISTS approvals_notify_headcount ON public.headcount_requests;
CREATE TRIGGER approvals_notify_headcount AFTER INSERT OR UPDATE OF approval_status ON public.headcount_requests
FOR EACH ROW EXECUTE FUNCTION public.approvals_on_headcount_request();

DROP TRIGGER IF EXISTS approvals_notify_probation ON public.probation_reviews;
CREATE TRIGGER approvals_notify_probation AFTER INSERT OR UPDATE OF decision ON public.probation_reviews
FOR EACH ROW EXECUTE FUNCTION public.approvals_on_probation_review();

DROP TRIGGER IF EXISTS approvals_notify_pip ON public.pip_plans;
CREATE TRIGGER approvals_notify_pip AFTER INSERT ON public.pip_plans
FOR EACH ROW EXECUTE FUNCTION public.approvals_on_pip_plan();

DROP TRIGGER IF EXISTS approvals_notify_signature ON public.document_signature_requests;
CREATE TRIGGER approvals_notify_signature AFTER INSERT ON public.document_signature_requests
FOR EACH ROW EXECUTE FUNCTION public.approvals_on_signature_request();

REVOKE ALL ON FUNCTION
  public.approvals_notify(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT),
  public.approvals_notify_hr(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT),
  public.approvals_employee_name(TEXT),
  public.approvals_on_leave_request(),
  public.approvals_on_kpi_version(),
  public.approvals_on_headcount_request(),
  public.approvals_on_probation_review(),
  public.approvals_on_pip_plan(),
  public.approvals_on_signature_request()
FROM PUBLIC, anon, authenticated;

COMMIT;
