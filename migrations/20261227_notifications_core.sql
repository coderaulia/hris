-- ==================================================
-- In-app notifications core
-- Date: 2026-12-27
-- Purpose:
-- One notifications table plus an internal helper that other migrations call
-- from SECURITY DEFINER triggers. Clients cannot insert notifications or call
-- the helper; a recipient can only read, mark as read, and delete their own.
-- Safe to re-run.
-- ==================================================

BEGIN;

CREATE TABLE IF NOT EXISTS public.notifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  recipient_employee_id TEXT NOT NULL REFERENCES public.employees(employee_id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  link_view TEXT,
  link_id TEXT,
  dedupe_key TEXT,
  read_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_notifications_recipient_created
  ON public.notifications (recipient_employee_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_notifications_dedupe
  ON public.notifications (recipient_employee_id, dedupe_key);

ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Read own notifications" ON public.notifications;
CREATE POLICY "Read own notifications" ON public.notifications
FOR SELECT TO authenticated
USING (recipient_employee_id = auth_employee_id());

DROP POLICY IF EXISTS "Mark own notifications read" ON public.notifications;
CREATE POLICY "Mark own notifications read" ON public.notifications
FOR UPDATE TO authenticated
USING (recipient_employee_id = auth_employee_id())
WITH CHECK (recipient_employee_id = auth_employee_id());

DROP POLICY IF EXISTS "Delete own notifications" ON public.notifications;
CREATE POLICY "Delete own notifications" ON public.notifications
FOR DELETE TO authenticated
USING (recipient_employee_id = auth_employee_id());

REVOKE ALL ON public.notifications FROM anon, authenticated;
GRANT SELECT, DELETE ON public.notifications TO authenticated;
GRANT UPDATE (read_at) ON public.notifications TO authenticated;

-- Internal helper. A repeated dedupe key for the same recipient is ignored.
-- Unknown or empty recipients are ignored so a trigger never blocks the
-- business write that fired it.
CREATE OR REPLACE FUNCTION public.notify_employee(
  p_recipient TEXT,
  p_kind TEXT,
  p_title TEXT,
  p_body TEXT DEFAULT '',
  p_link_view TEXT DEFAULT NULL,
  p_link_id TEXT DEFAULT NULL,
  p_dedupe_key TEXT DEFAULT NULL
)
RETURNS VOID
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  INSERT INTO public.notifications
    (recipient_employee_id, kind, title, body, link_view, link_id, dedupe_key)
  SELECT e.employee_id, p_kind, p_title, coalesce(p_body, ''), p_link_view, p_link_id, p_dedupe_key
  FROM public.employees e
  WHERE e.employee_id = p_recipient
  ON CONFLICT (recipient_employee_id, dedupe_key) DO NOTHING;
$$;

REVOKE ALL ON FUNCTION public.notify_employee(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated;

COMMIT;
