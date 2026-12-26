-- Rollback: employment contracts and expiry reminders
-- WARNING: destroys all contract records. Notifications already sent are kept.

BEGIN;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    EXECUTE $cron$SELECT cron.unschedule(jobid) FROM cron.job WHERE jobname = 'expiry-reminders-daily'$cron$;
  END IF;
END $$;

DROP FUNCTION IF EXISTS public.generate_expiry_reminders();
DROP FUNCTION IF EXISTS public.run_expiry_reminders();
DROP VIEW IF EXISTS public.expiring_employment_items;
DROP FUNCTION IF EXISTS public.renew_employment_contract(UUID, TEXT, TEXT, DATE, DATE, TEXT);
DROP TABLE IF EXISTS public.expiry_reminder_log;
DROP TABLE IF EXISTS public.employment_contracts;
DROP FUNCTION IF EXISTS public.guard_employment_contract();

COMMIT;
