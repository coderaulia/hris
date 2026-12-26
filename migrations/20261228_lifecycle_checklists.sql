-- ==================================================
-- Onboarding and offboarding checklists
-- Date: 2026-12-27
-- Requires: 20261227_notifications_core.sql
-- Purpose:
-- - lifecycle_templates / lifecycle_template_tasks : reusable checklists
-- - lifecycle_processes        : one running checklist per employee and kind
-- - lifecycle_process_private  : offboarding reason and HR notes (HR only)
-- - lifecycle_tasks            : copied from the template at start time
-- - start_lifecycle_process RPC, auto-complete, notifications, RLS
-- Offboarding never deletes the employee or disables logins.
-- Safe to re-run.
-- ==================================================

BEGIN;

CREATE TABLE IF NOT EXISTS public.lifecycle_templates (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  kind        TEXT NOT NULL CHECK (kind IN ('onboarding', 'offboarding')),
  name        TEXT NOT NULL CHECK (btrim(name) <> ''),
  department  TEXT,
  active      BOOLEAN NOT NULL DEFAULT TRUE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.lifecycle_template_tasks (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  template_id     UUID NOT NULL REFERENCES public.lifecycle_templates (id) ON DELETE CASCADE,
  sort_order      INTEGER NOT NULL DEFAULT 0,
  title           TEXT NOT NULL CHECK (btrim(title) <> ''),
  description     TEXT NOT NULL DEFAULT '',
  assignee_type   TEXT NOT NULL CHECK (assignee_type IN ('hr', 'manager', 'employee', 'it')),
  due_offset_days INTEGER NOT NULL DEFAULT 0 CHECK (due_offset_days BETWEEN -365 AND 365)
);

CREATE TABLE IF NOT EXISTS public.lifecycle_processes (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id         TEXT NOT NULL REFERENCES public.employees (employee_id) ON DELETE CASCADE,
  employee_name       TEXT NOT NULL DEFAULT '',  -- snapshot: assignees may not read the employee row
  kind                TEXT NOT NULL CHECK (kind IN ('onboarding', 'offboarding')),
  template_id         UUID REFERENCES public.lifecycle_templates (id) ON DELETE SET NULL,
  anchor_date         DATE NOT NULL,             -- join date or last working day
  status              TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'completed', 'cancelled')),
  visible_to_employee BOOLEAN NOT NULL DEFAULT FALSE,
  started_by          TEXT,
  completed_at        TIMESTAMPTZ,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_lifecycle_processes_one_active
  ON public.lifecycle_processes (employee_id, kind) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS idx_lifecycle_processes_employee
  ON public.lifecycle_processes (employee_id);

CREATE TABLE IF NOT EXISTS public.lifecycle_process_private (
  process_id UUID PRIMARY KEY REFERENCES public.lifecycle_processes (id) ON DELETE CASCADE,
  reason     TEXT CHECK (reason IN ('resignation', 'contract_end', 'termination', 'retirement', 'other')),
  hr_note    TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS public.lifecycle_tasks (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  process_id           UUID NOT NULL REFERENCES public.lifecycle_processes (id) ON DELETE CASCADE,
  sort_order           INTEGER NOT NULL DEFAULT 0,
  title                TEXT NOT NULL CHECK (btrim(title) <> ''),
  description          TEXT NOT NULL DEFAULT '',
  assignee_type        TEXT NOT NULL CHECK (assignee_type IN ('hr', 'manager', 'employee', 'it')),
  assignee_employee_id TEXT REFERENCES public.employees (employee_id) ON DELETE SET NULL,
  assignee_name        TEXT,
  due_date             DATE NOT NULL,
  status               TEXT NOT NULL DEFAULT 'todo' CHECK (status IN ('todo', 'done', 'skipped')),
  completed_by         TEXT,
  completed_at         TIMESTAMPTZ,
  note                 TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_lifecycle_tasks_process ON public.lifecycle_tasks (process_id);
CREATE INDEX IF NOT EXISTS idx_lifecycle_tasks_assignee ON public.lifecycle_tasks (assignee_employee_id);

-- --------------------------------------------------
-- Access helpers (SECURITY DEFINER avoids recursive policies)
-- --------------------------------------------------
-- HR and superadmin, except on their own checklist that is not shared with them.
CREATE OR REPLACE FUNCTION public.lifecycle_can_manage(p_employee_id TEXT, p_visible BOOLEAN)
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT (is_superadmin() OR is_hr_user())
     AND (p_visible OR p_employee_id IS DISTINCT FROM auth_employee_id());
$$;

CREATE OR REPLACE FUNCTION public.lifecycle_is_team(p_employee_id TEXT)
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.employees e
    WHERE e.employee_id = p_employee_id
      AND e.manager_id = auth_employee_id()
      AND e.employee_id <> auth_employee_id()
  );
$$;

CREATE OR REPLACE FUNCTION public.lifecycle_has_task(p_process_id UUID, p_employee_id TEXT)
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT p_employee_id <> auth_employee_id() AND EXISTS (
    SELECT 1 FROM public.lifecycle_tasks t
    WHERE t.process_id = p_process_id AND t.assignee_employee_id = auth_employee_id()
  );
$$;

CREATE OR REPLACE FUNCTION public.lifecycle_manages_process(p_process_id UUID)
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.lifecycle_processes p
    WHERE p.id = p_process_id AND lifecycle_can_manage(p.employee_id, p.visible_to_employee)
  );
$$;

CREATE OR REPLACE FUNCTION public.lifecycle_task_access(p_process_id UUID, p_assignee TEXT, p_write BOOLEAN)
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.lifecycle_processes p
    WHERE p.id = p_process_id AND (
      lifecycle_can_manage(p.employee_id, p.visible_to_employee)
      OR (p_assignee = auth_employee_id()
          AND (p.visible_to_employee OR p.employee_id <> auth_employee_id())
          AND (NOT p_write OR p.status <> 'cancelled'))
      OR (NOT p_write AND (
            (p.employee_id = auth_employee_id() AND p.visible_to_employee)
            OR lifecycle_is_team(p.employee_id)))
    )
  );
$$;

-- --------------------------------------------------
-- Triggers
-- --------------------------------------------------
-- SECURITY INVOKER on purpose: current_user tells a direct client write apart
-- from the database's own updates (auto-complete, seeding).
CREATE OR REPLACE FUNCTION public.lifecycle_guard_process()
RETURNS TRIGGER LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF current_user = 'authenticated'
     AND NEW.status IS DISTINCT FROM OLD.status
     AND NOT (OLD.status = 'active' AND NEW.status = 'cancelled') THEN
    RAISE EXCEPTION 'lifecycle: only an active process can be cancelled' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.lifecycle_guard_task()
RETURNS TRIGGER LANGUAGE plpgsql SET search_path = public AS $$
DECLARE
  v_client  BOOLEAN := current_user = 'authenticated';
  v_manages BOOLEAN;
  v_subject TEXT;
BEGIN
  IF v_client THEN
    v_manages := lifecycle_manages_process(NEW.process_id);
    IF TG_OP = 'INSERT' THEN
      NEW.status := 'todo';
    ELSIF NOT v_manages THEN
      IF (to_jsonb(NEW) - ARRAY['status', 'note']) IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status', 'note']) THEN
        RAISE EXCEPTION 'lifecycle: you can only change the status and note of your task' USING ERRCODE = '42501';
      END IF;
      SELECT p.employee_id INTO v_subject FROM public.lifecycle_processes p WHERE p.id = NEW.process_id;
      IF NEW.status = 'skipped' AND OLD.status <> 'skipped' AND v_subject = auth_employee_id() THEN
        RAISE EXCEPTION 'lifecycle: ask HR to skip a task on your own checklist' USING ERRCODE = '42501';
      END IF;
    END IF;
  END IF;

  IF NEW.status = 'skipped' AND btrim(NEW.note) = '' THEN
    RAISE EXCEPTION 'lifecycle: a reason is required to skip a task' USING ERRCODE = '23514';
  END IF;

  IF NEW.status = 'todo' THEN
    NEW.completed_by := NULL;
    NEW.completed_at := NULL;
  ELSIF TG_OP = 'UPDATE' AND NEW.status = OLD.status THEN
    IF v_client THEN
      NEW.completed_by := OLD.completed_by;
      NEW.completed_at := OLD.completed_at;
    END IF;
  ELSIF v_client THEN
    NEW.completed_by := auth_employee_id();
    NEW.completed_at := NOW();
  ELSE
    NEW.completed_at := coalesce(NEW.completed_at, NOW());
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.lifecycle_name_assignee()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  SELECT e.name INTO NEW.assignee_name FROM public.employees e WHERE e.employee_id = NEW.assignee_employee_id;
  RETURN NEW;
END;
$$;

-- One notification per person and process, whatever the number of tasks.
CREATE OR REPLACE FUNCTION public.lifecycle_notify_assignee(p_process_id UUID, p_recipient TEXT)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  p public.lifecycle_processes;
BEGIN
  SELECT * INTO p FROM public.lifecycle_processes WHERE id = p_process_id;
  IF p_recipient IS NULL OR p.status = 'cancelled'
     OR (p_recipient = p.employee_id AND NOT p.visible_to_employee) THEN
    RETURN;
  END IF;
  PERFORM public.notify_employee(
    p_recipient, 'lifecycle_tasks',
    initcap(p.kind) || ' tasks: ' || p.employee_name,
    'You have checklist tasks to complete.',
    'records-lifecycle', p.id::text, 'lifecycle-start:' || p.id);
END;
$$;

CREATE OR REPLACE FUNCTION public.lifecycle_after_task()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  p      public.lifecycle_processes;
  v_open BOOLEAN;
BEGIN
  IF TG_OP = 'INSERT' OR NEW.assignee_employee_id IS DISTINCT FROM OLD.assignee_employee_id THEN
    PERFORM lifecycle_notify_assignee(NEW.process_id, NEW.assignee_employee_id);
  END IF;

  -- Row lock so two people finishing the last two tasks cannot both miss completion.
  SELECT * INTO p FROM public.lifecycle_processes WHERE id = NEW.process_id FOR UPDATE;
  IF p.id IS NULL OR p.status = 'cancelled' THEN
    RETURN NULL;
  END IF;
  SELECT EXISTS (SELECT 1 FROM public.lifecycle_tasks WHERE process_id = p.id AND status = 'todo') INTO v_open;

  IF p.status = 'active' AND NOT v_open THEN
    UPDATE public.lifecycle_processes SET status = 'completed', completed_at = NOW() WHERE id = p.id;
    PERFORM public.notify_employee(
      e.employee_id, 'lifecycle_completed',
      initcap(p.kind) || ' completed: ' || p.employee_name,
      'All checklist tasks are done or skipped.',
      'records-lifecycle', p.id::text, 'lifecycle-done:' || p.id)
    FROM public.employees e
    WHERE (e.role = 'hr' OR lower(coalesce(e.department, '')) = 'hr'
           OR lower(coalesce(e.department, '')) LIKE '%human resource%')
      AND (p.visible_to_employee OR e.employee_id <> p.employee_id);
  ELSIF p.status = 'completed' AND v_open THEN
    UPDATE public.lifecycle_processes SET status = 'active', completed_at = NULL WHERE id = p.id;
  END IF;
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.lifecycle_after_share()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.lifecycle_tasks
             WHERE process_id = NEW.id AND assignee_employee_id = NEW.employee_id) THEN
    PERFORM lifecycle_notify_assignee(NEW.id, NEW.employee_id);
  END IF;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_lifecycle_guard_process ON public.lifecycle_processes;
CREATE TRIGGER trg_lifecycle_guard_process BEFORE UPDATE ON public.lifecycle_processes
FOR EACH ROW EXECUTE FUNCTION public.lifecycle_guard_process();

DROP TRIGGER IF EXISTS trg_lifecycle_after_share ON public.lifecycle_processes;
CREATE TRIGGER trg_lifecycle_after_share AFTER UPDATE OF visible_to_employee ON public.lifecycle_processes
FOR EACH ROW WHEN (NEW.visible_to_employee AND NOT OLD.visible_to_employee)
EXECUTE FUNCTION public.lifecycle_after_share();

DROP TRIGGER IF EXISTS trg_lifecycle_guard_task ON public.lifecycle_tasks;
CREATE TRIGGER trg_lifecycle_guard_task BEFORE INSERT OR UPDATE ON public.lifecycle_tasks
FOR EACH ROW EXECUTE FUNCTION public.lifecycle_guard_task();

-- Named to run after the guard (triggers fire in name order).
DROP TRIGGER IF EXISTS trg_lifecycle_name_assignee ON public.lifecycle_tasks;
CREATE TRIGGER trg_lifecycle_name_assignee BEFORE INSERT OR UPDATE OF assignee_employee_id ON public.lifecycle_tasks
FOR EACH ROW EXECUTE FUNCTION public.lifecycle_name_assignee();

DROP TRIGGER IF EXISTS trg_lifecycle_after_task ON public.lifecycle_tasks;
CREATE TRIGGER trg_lifecycle_after_task AFTER INSERT OR UPDATE OF status, assignee_employee_id ON public.lifecycle_tasks
FOR EACH ROW EXECUTE FUNCTION public.lifecycle_after_task();

-- --------------------------------------------------
-- Start a process
-- --------------------------------------------------
-- Internal: no permission checks, not callable by clients (also used by the demo seed).
CREATE OR REPLACE FUNCTION public.lifecycle_start_internal(
  p_employee_id TEXT, p_kind TEXT, p_template_id UUID, p_anchor_date DATE,
  p_reason TEXT, p_starter TEXT, p_visible BOOLEAN DEFAULT NULL
)
RETURNS UUID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_employee public.employees;
  v_id       UUID;
BEGIN
  SELECT * INTO v_employee FROM public.employees WHERE employee_id = p_employee_id;
  IF v_employee.employee_id IS NULL THEN
    RAISE EXCEPTION 'lifecycle: employee not found';
  END IF;
  IF p_anchor_date IS NULL THEN
    RAISE EXCEPTION 'lifecycle: a date is required';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.lifecycle_templates
                 WHERE id = p_template_id AND kind = p_kind AND active) THEN
    RAISE EXCEPTION 'lifecycle: template not found or inactive';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.lifecycle_template_tasks WHERE template_id = p_template_id) THEN
    RAISE EXCEPTION 'lifecycle: template has no tasks';
  END IF;
  IF p_kind = 'offboarding' AND p_reason IS NULL THEN
    RAISE EXCEPTION 'lifecycle: an offboarding reason is required';
  END IF;

  INSERT INTO public.lifecycle_processes
    (employee_id, employee_name, kind, template_id, anchor_date, visible_to_employee, started_by)
  VALUES
    (p_employee_id, v_employee.name, p_kind, p_template_id, p_anchor_date,
     coalesce(p_visible, p_kind = 'onboarding'), p_starter)
  RETURNING id INTO v_id;

  INSERT INTO public.lifecycle_process_private (process_id, reason)
  VALUES (v_id, CASE WHEN p_kind = 'offboarding' THEN p_reason END);

  INSERT INTO public.lifecycle_tasks
    (process_id, sort_order, title, description, assignee_type, assignee_employee_id, due_date)
  SELECT v_id, t.sort_order, t.title, t.description, t.assignee_type,
         CASE t.assignee_type
           WHEN 'employee' THEN p_employee_id
           WHEN 'manager' THEN coalesce(
             (SELECT m.employee_id FROM public.employees m
              WHERE m.employee_id = v_employee.manager_id AND m.employee_id <> p_employee_id),
             p_starter)
           ELSE p_starter
         END,
         p_anchor_date + t.due_offset_days
  FROM public.lifecycle_template_tasks t
  WHERE t.template_id = p_template_id;

  RETURN v_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.start_lifecycle_process(
  p_employee_id TEXT, p_kind TEXT, p_template_id UUID, p_anchor_date DATE,
  p_reason TEXT DEFAULT NULL, p_visible BOOLEAN DEFAULT NULL
)
RETURNS UUID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT coalesce(is_superadmin() OR is_hr_user(), FALSE) THEN
    RAISE EXCEPTION 'lifecycle: only HR can start a process' USING ERRCODE = '42501';
  END IF;
  IF p_employee_id = auth_employee_id() THEN
    RAISE EXCEPTION 'lifecycle: another HR user must start your own checklist' USING ERRCODE = '42501';
  END IF;
  RETURN lifecycle_start_internal(
    p_employee_id, p_kind, p_template_id, p_anchor_date, p_reason, auth_employee_id(), p_visible);
END;
$$;

-- --------------------------------------------------
-- Function privileges
-- --------------------------------------------------
REVOKE ALL ON FUNCTION public.lifecycle_start_internal(TEXT, TEXT, UUID, DATE, TEXT, TEXT, BOOLEAN) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.lifecycle_notify_assignee(UUID, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.lifecycle_name_assignee() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.lifecycle_after_task() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.lifecycle_after_share() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.lifecycle_guard_process() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.lifecycle_guard_task() FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION public.start_lifecycle_process(TEXT, TEXT, UUID, DATE, TEXT, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.start_lifecycle_process(TEXT, TEXT, UUID, DATE, TEXT, BOOLEAN) TO authenticated;

-- Policy helpers must be executable by the querying role.
REVOKE ALL ON FUNCTION public.lifecycle_can_manage(TEXT, BOOLEAN) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.lifecycle_is_team(TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.lifecycle_has_task(UUID, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.lifecycle_manages_process(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.lifecycle_task_access(UUID, TEXT, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.lifecycle_can_manage(TEXT, BOOLEAN) TO authenticated;
GRANT EXECUTE ON FUNCTION public.lifecycle_is_team(TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.lifecycle_has_task(UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.lifecycle_manages_process(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.lifecycle_task_access(UUID, TEXT, BOOLEAN) TO authenticated;

-- --------------------------------------------------
-- RLS and grants
-- --------------------------------------------------
ALTER TABLE public.lifecycle_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.lifecycle_template_tasks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.lifecycle_processes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.lifecycle_process_private ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.lifecycle_tasks ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "HR manage lifecycle templates" ON public.lifecycle_templates;
CREATE POLICY "HR manage lifecycle templates" ON public.lifecycle_templates
FOR ALL TO authenticated
USING (is_superadmin() OR is_hr_user())
WITH CHECK (is_superadmin() OR is_hr_user());

DROP POLICY IF EXISTS "HR manage lifecycle template tasks" ON public.lifecycle_template_tasks;
CREATE POLICY "HR manage lifecycle template tasks" ON public.lifecycle_template_tasks
FOR ALL TO authenticated
USING (is_superadmin() OR is_hr_user())
WITH CHECK (is_superadmin() OR is_hr_user());

DROP POLICY IF EXISTS "Read lifecycle processes" ON public.lifecycle_processes;
CREATE POLICY "Read lifecycle processes" ON public.lifecycle_processes
FOR SELECT TO authenticated
USING (
  lifecycle_can_manage(employee_id, visible_to_employee)
  OR (employee_id = auth_employee_id() AND visible_to_employee)
  OR lifecycle_is_team(employee_id)
  OR lifecycle_has_task(id, employee_id)
);

DROP POLICY IF EXISTS "HR update lifecycle processes" ON public.lifecycle_processes;
CREATE POLICY "HR update lifecycle processes" ON public.lifecycle_processes
FOR UPDATE TO authenticated
USING (lifecycle_can_manage(employee_id, visible_to_employee))
WITH CHECK (lifecycle_can_manage(employee_id, visible_to_employee));

DROP POLICY IF EXISTS "HR manage lifecycle private" ON public.lifecycle_process_private;
CREATE POLICY "HR manage lifecycle private" ON public.lifecycle_process_private
FOR ALL TO authenticated
USING (lifecycle_manages_process(process_id))
WITH CHECK (lifecycle_manages_process(process_id));

DROP POLICY IF EXISTS "Read lifecycle tasks" ON public.lifecycle_tasks;
CREATE POLICY "Read lifecycle tasks" ON public.lifecycle_tasks
FOR SELECT TO authenticated
USING (lifecycle_task_access(process_id, assignee_employee_id, FALSE));

DROP POLICY IF EXISTS "HR add lifecycle tasks" ON public.lifecycle_tasks;
CREATE POLICY "HR add lifecycle tasks" ON public.lifecycle_tasks
FOR INSERT TO authenticated
WITH CHECK (
  lifecycle_manages_process(process_id)
  AND EXISTS (SELECT 1 FROM public.lifecycle_processes p WHERE p.id = process_id AND p.status <> 'cancelled')
);

DROP POLICY IF EXISTS "Update lifecycle tasks" ON public.lifecycle_tasks;
CREATE POLICY "Update lifecycle tasks" ON public.lifecycle_tasks
FOR UPDATE TO authenticated
USING (lifecycle_task_access(process_id, assignee_employee_id, TRUE))
WITH CHECK (lifecycle_task_access(process_id, assignee_employee_id, TRUE));

REVOKE ALL ON public.lifecycle_templates, public.lifecycle_template_tasks, public.lifecycle_processes,
  public.lifecycle_process_private, public.lifecycle_tasks FROM anon, authenticated;

GRANT SELECT, INSERT, UPDATE, DELETE ON public.lifecycle_templates, public.lifecycle_template_tasks TO authenticated;
GRANT SELECT ON public.lifecycle_processes TO authenticated;
GRANT UPDATE (status, visible_to_employee) ON public.lifecycle_processes TO authenticated;
GRANT SELECT, INSERT, UPDATE ON public.lifecycle_process_private TO authenticated;
GRANT SELECT ON public.lifecycle_tasks TO authenticated;
GRANT INSERT (process_id, sort_order, title, description, assignee_type, assignee_employee_id, due_date)
  ON public.lifecycle_tasks TO authenticated;
GRANT UPDATE (status, note, title, description, assignee_type, assignee_employee_id, due_date)
  ON public.lifecycle_tasks TO authenticated;

-- --------------------------------------------------
-- Default templates. Fixed ids: tasks are only inserted with a new template,
-- so HR edits survive a re-run.
-- --------------------------------------------------
WITH added AS (
  INSERT INTO public.lifecycle_templates (id, kind, name)
  VALUES ('11fec000-0000-4000-8000-000000000001', 'onboarding', 'Default onboarding')
  ON CONFLICT (id) DO NOTHING
  RETURNING id
)
INSERT INTO public.lifecycle_template_tasks
  (template_id, sort_order, title, description, assignee_type, due_offset_days)
SELECT added.id, t.* FROM added CROSS JOIN (VALUES
  (10, 'Employment contract signed', 'PKWT or PKWTT signed by both parties and filed.', 'hr', -3),
  (20, 'Submit NPWP, BPJS and bank data', 'KTP, KK, NPWP, BPJS numbers and payroll bank account.', 'employee', 3),
  (30, 'Register BPJS Kesehatan and Ketenagakerjaan', 'Register or transfer membership.', 'hr', 14),
  (40, 'Prepare accounts and laptop', 'Email, system access and equipment.', 'it', -1),
  (50, 'Explain work site and shift', 'Location, working hours, attendance clock-in and leave rules.', 'manager', 0),
  (60, 'Assign a buddy', 'Pick a colleague for the first month.', 'manager', 0),
  (70, 'Set probation goals', 'Agree goals and the probation review date.', 'manager', 14),
  (80, '30-day check-in', 'Review how the first month went.', 'manager', 30)
) AS t(sort_order, title, description, assignee_type, due_offset_days);

WITH added AS (
  INSERT INTO public.lifecycle_templates (id, kind, name)
  VALUES ('11fec000-0000-4000-8000-000000000002', 'offboarding', 'Default offboarding')
  ON CONFLICT (id) DO NOTHING
  RETURNING id
)
INSERT INTO public.lifecycle_template_tasks
  (template_id, sort_order, title, description, assignee_type, due_offset_days)
SELECT added.id, t.* FROM added CROSS JOIN (VALUES
  (10, 'Resignation or termination letter filed', 'Signed letter stored in the employee file.', 'hr', -30),
  (20, 'Write handover notes', 'Open work, contacts and where files are kept.', 'employee', -7),
  (30, 'Confirm handover', 'Successor has what they need.', 'manager', -2),
  (40, 'Exit interview', 'Collect feedback.', 'hr', -3),
  (50, 'Check final attendance and leave balance', 'Needed for the final pay calculation.', 'hr', -2),
  (60, 'Return company assets', 'Laptop, ID card, keys and other equipment.', 'employee', 0),
  (70, 'Revoke access', 'Remove login under Users & Roles, email and other system access.', 'it', 0),
  (80, 'Deactivate BPJS membership', 'Report the exit to BPJS Kesehatan and Ketenagakerjaan.', 'hr', 7),
  (90, 'Issue paklaring', 'Employment reference letter (surat keterangan kerja).', 'hr', 7)
) AS t(sort_order, title, description, assignee_type, due_offset_days);

COMMIT;
