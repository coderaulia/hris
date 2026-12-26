-- ==================================================
-- Employment contracts and expiry reminders
-- Date: 2026-12-27
-- Requires: 20261227_notifications_core.sql (notify_employee)
-- - employment_contracts : PKWT / PKWTT / PKHL register
-- - renew_employment_contract() : atomic renew / convert
-- - expiring_employment_items : contracts + probation due within 90 days
-- - run_expiry_reminders() (internal) / generate_expiry_reminders() (app)
-- Safe to re-run
-- ==================================================

BEGIN;

CREATE TABLE IF NOT EXISTS public.employment_contracts (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id      TEXT NOT NULL REFERENCES public.employees(employee_id) ON DELETE CASCADE,
  contract_type    TEXT NOT NULL CHECK (contract_type IN ('PKWT', 'PKWTT', 'PKHL')),
  contract_number  TEXT NOT NULL CHECK (btrim(contract_number) <> ''),
  start_date       DATE NOT NULL,
  end_date         DATE,
  status           TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'renewed', 'ended')),
  renewed_from_id  UUID REFERENCES public.employment_contracts(id) ON DELETE SET NULL,
  notes            TEXT NOT NULL DEFAULT '',
  created_by       TEXT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT employment_contracts_end_date_by_type CHECK (
    (contract_type = 'PKWT' AND end_date IS NOT NULL)
    OR (contract_type = 'PKWTT' AND end_date IS NULL)
    OR contract_type = 'PKHL'
  ),
  CONSTRAINT employment_contracts_date_order CHECK (end_date IS NULL OR end_date >= start_date),
  CONSTRAINT employment_contracts_not_self CHECK (renewed_from_id IS DISTINCT FROM id)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_employment_contracts_one_active
  ON public.employment_contracts (employee_id) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS idx_employment_contracts_employee
  ON public.employment_contracts (employee_id, start_date);
CREATE INDEX IF NOT EXISTS idx_employment_contracts_end_date
  ON public.employment_contracts (end_date) WHERE status = 'active';

-- Keeps ownership and history columns honest even for direct REST writes.
CREATE OR REPLACE FUNCTION public.guard_employment_contract()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.created_by := COALESCE(auth_employee_id(), NEW.created_by);
    IF NEW.renewed_from_id IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM public.employment_contracts c
      WHERE c.id = NEW.renewed_from_id AND c.employee_id = NEW.employee_id
    ) THEN
      RAISE EXCEPTION 'renewed_from_id must belong to the same employee' USING ERRCODE = '23514';
    END IF;
  ELSE
    -- renewed_from_id may only be cleared (ON DELETE SET NULL).
    IF NEW.employee_id IS DISTINCT FROM OLD.employee_id
       OR NEW.created_by IS DISTINCT FROM OLD.created_by
       OR NEW.created_at IS DISTINCT FROM OLD.created_at
       OR (NEW.renewed_from_id IS NOT NULL AND NEW.renewed_from_id IS DISTINCT FROM OLD.renewed_from_id) THEN
      RAISE EXCEPTION 'Contract ownership and history cannot be changed' USING ERRCODE = '23514';
    END IF;
  END IF;
  NEW.updated_at := NOW();
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.guard_employment_contract() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_guard_employment_contract ON public.employment_contracts;
CREATE TRIGGER trg_guard_employment_contract
BEFORE INSERT OR UPDATE ON public.employment_contracts
FOR EACH ROW EXECUTE FUNCTION public.guard_employment_contract();

ALTER TABLE public.employment_contracts ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Read contracts by scope" ON public.employment_contracts;
CREATE POLICY "Read contracts by scope" ON public.employment_contracts
FOR SELECT TO authenticated
USING (is_superadmin() OR is_hr_user() OR can_access_employee(employee_id));

-- HR cannot write their own contract: nobody signs off their own employment terms.
DROP POLICY IF EXISTS "HR add contracts" ON public.employment_contracts;
CREATE POLICY "HR add contracts" ON public.employment_contracts
FOR INSERT TO authenticated
WITH CHECK (is_superadmin() OR (is_hr_user() AND employee_id IS DISTINCT FROM auth_employee_id()));

DROP POLICY IF EXISTS "HR update contracts" ON public.employment_contracts;
CREATE POLICY "HR update contracts" ON public.employment_contracts
FOR UPDATE TO authenticated
USING (is_superadmin() OR (is_hr_user() AND employee_id IS DISTINCT FROM auth_employee_id()))
WITH CHECK (is_superadmin() OR (is_hr_user() AND employee_id IS DISTINCT FROM auth_employee_id()));

-- No DELETE: the register keeps history.
REVOKE ALL ON public.employment_contracts FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.employment_contracts TO authenticated;

-- --------------------------------------------------
-- Renew or convert (PKWT -> PKWTT) in one transaction
-- --------------------------------------------------
CREATE OR REPLACE FUNCTION public.renew_employment_contract(
  p_contract_id UUID,
  p_contract_type TEXT,
  p_contract_number TEXT,
  p_start_date DATE,
  p_end_date DATE DEFAULT NULL,
  p_notes TEXT DEFAULT ''
)
RETURNS public.employment_contracts
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_old public.employment_contracts;
  v_new public.employment_contracts;
BEGIN
  IF NOT COALESCE(is_superadmin() OR is_hr_user(), FALSE) THEN
    RAISE EXCEPTION 'Only HR can renew contracts' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_old FROM public.employment_contracts WHERE id = p_contract_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Contract not found' USING ERRCODE = 'P0002';
  END IF;
  IF NOT is_superadmin() AND v_old.employee_id IS NOT DISTINCT FROM auth_employee_id() THEN
    RAISE EXCEPTION 'You cannot renew your own contract' USING ERRCODE = '42501';
  END IF;
  IF v_old.status <> 'active' OR v_old.contract_type = 'PKWTT' THEN
    RAISE EXCEPTION 'Only an active PKWT or PKHL contract can be renewed' USING ERRCODE = '23514';
  END IF;
  IF p_start_date IS NULL OR p_start_date <= v_old.start_date THEN
    RAISE EXCEPTION 'The new contract must start after the current one' USING ERRCODE = '23514';
  END IF;

  -- An early replacement shortens the old term so PKWT duration is not counted twice.
  UPDATE public.employment_contracts
  SET status = 'renewed',
      end_date = CASE WHEN end_date >= p_start_date THEN p_start_date - 1 ELSE end_date END
  WHERE id = v_old.id;

  INSERT INTO public.employment_contracts
    (employee_id, contract_type, contract_number, start_date, end_date, renewed_from_id, notes)
  VALUES
    (v_old.employee_id, p_contract_type, btrim(p_contract_number), p_start_date, p_end_date, v_old.id, COALESCE(p_notes, ''))
  RETURNING * INTO v_new;

  RETURN v_new;
END;
$$;

REVOKE ALL ON FUNCTION public.renew_employment_contract(UUID, TEXT, TEXT, DATE, DATE, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.renew_employment_contract(UUID, TEXT, TEXT, DATE, DATE, TEXT) TO authenticated;

-- --------------------------------------------------
-- Expiring contracts and probation periods
-- --------------------------------------------------
DROP VIEW IF EXISTS public.expiring_employment_items;
CREATE VIEW public.expiring_employment_items
WITH (security_invoker = true)
AS
SELECT
  'contract'::text AS item_type, c.id AS item_id, c.employee_id, e.name AS employee_name,
  e.department, e.manager_id, c.contract_type, c.end_date,
  (c.end_date - CURRENT_DATE) AS days_remaining
FROM public.employment_contracts c
JOIN public.employees e ON e.employee_id = c.employee_id
WHERE c.status = 'active' AND c.end_date IS NOT NULL AND c.end_date - CURRENT_DATE <= 90
UNION ALL
SELECT
  'probation'::text, p.id, p.employee_id, e.name,
  e.department, e.manager_id, NULL::text, p.review_period_end,
  (p.review_period_end - CURRENT_DATE)
FROM (
  -- Only the latest review counts, so an old "extend" is not reported after a later "pass".
  SELECT DISTINCT ON (employee_id) id, employee_id, review_period_end, decision
  FROM public.probation_reviews
  ORDER BY employee_id, review_period_end DESC NULLS LAST, created_at DESC
) p
JOIN public.employees e ON e.employee_id = p.employee_id
WHERE p.decision IN ('pending', 'extend') AND p.review_period_end - CURRENT_DATE <= 90;

REVOKE ALL ON public.expiring_employment_items FROM anon, authenticated;
GRANT SELECT ON public.expiring_employment_items TO authenticated;

-- --------------------------------------------------
-- Reminders
-- Sent reminders are logged separately so deleting a notification
-- does not make the next run send it again.
-- --------------------------------------------------
CREATE TABLE IF NOT EXISTS public.expiry_reminder_log (
  recipient_employee_id TEXT NOT NULL REFERENCES public.employees(employee_id) ON DELETE CASCADE,
  dedupe_key            TEXT NOT NULL,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (recipient_employee_id, dedupe_key)
);

ALTER TABLE public.expiry_reminder_log ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "HR read reminder log" ON public.expiry_reminder_log;
CREATE POLICY "HR read reminder log" ON public.expiry_reminder_log
FOR SELECT TO authenticated
USING (is_superadmin() OR is_hr_user());
REVOKE ALL ON public.expiry_reminder_log FROM anon, authenticated;
GRANT SELECT ON public.expiry_reminder_log TO authenticated;

-- Internal: used by the app wrapper, pg_cron and the demo seed.
CREATE OR REPLACE FUNCTION public.run_expiry_reminders()
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  item RECORD;
  recipient TEXT;
  v_key TEXT;
  v_title TEXT;
  v_count INTEGER := 0;
BEGIN
  FOR item IN
    SELECT i.*,
      -- Only the most urgent threshold reached.
      CASE
        WHEN i.days_remaining < 0 THEN 'overdue'
        WHEN i.days_remaining <= 7 THEN '7'
        WHEN i.days_remaining <= 14 THEN '14'
        WHEN i.days_remaining <= 30 THEN '30'
        ELSE '60'
      END AS threshold
    FROM public.expiring_employment_items i
    WHERE i.days_remaining <= 60
  LOOP
    -- The end date is part of the key so an extended term is reminded again.
    v_key := 'expiry:' || item.item_type || ':' || item.item_id || ':' || item.end_date || ':' || item.threshold;
    v_title := CASE item.item_type WHEN 'contract' THEN item.contract_type || ' contract' ELSE 'Probation period' END
      || CASE
           WHEN item.days_remaining < 0 THEN ' is overdue'
           WHEN item.days_remaining = 0 THEN ' ends today'
           WHEN item.days_remaining = 1 THEN ' ends in 1 day'
           ELSE ' ends in ' || item.days_remaining || ' days'
         END;

    FOR recipient IN
      SELECT e.employee_id FROM public.employees e
      WHERE e.role = 'hr'
         OR lower(coalesce(e.department, '')) = 'hr'
         OR lower(coalesce(e.department, '')) LIKE '%human resource%'
         OR e.employee_id = item.manager_id
    LOOP
      INSERT INTO public.expiry_reminder_log (recipient_employee_id, dedupe_key)
      VALUES (recipient, v_key)
      ON CONFLICT DO NOTHING;
      IF FOUND THEN
        PERFORM public.notify_employee(
          recipient, 'contract_expiry', v_title,
          item.employee_name || ': end date ' || to_char(item.end_date, 'DD Mon YYYY') || '.',
          'records-contracts', item.item_id::text, v_key);
        v_count := v_count + 1;
      END IF;
    END LOOP;
  END LOOP;
  RETURN v_count;
END;
$$;

REVOKE ALL ON FUNCTION public.run_expiry_reminders() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.run_expiry_reminders() TO service_role;

CREATE OR REPLACE FUNCTION public.generate_expiry_reminders()
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT COALESCE(is_superadmin() OR is_hr_user() OR is_manager(), FALSE) THEN
    RAISE EXCEPTION 'Access denied: insufficient role' USING ERRCODE = '42501';
  END IF;
  RETURN public.run_expiry_reminders();
END;
$$;

REVOKE ALL ON FUNCTION public.generate_expiry_reminders() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.generate_expiry_reminders() TO authenticated;

-- Daily run when pg_cron is available (01:00 UTC = 08:00 WIB). No-op otherwise.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    EXECUTE $cron$SELECT cron.schedule('expiry-reminders-daily', '0 1 * * *', 'SELECT public.run_expiry_reminders()')$cron$;
  END IF;
END $$;

COMMIT;
