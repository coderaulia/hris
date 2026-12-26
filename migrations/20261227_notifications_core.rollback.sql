-- Rollback: remove in-app notifications (deletes stored notifications)

BEGIN;

DROP FUNCTION IF EXISTS public.notify_employee(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT);
DROP TABLE IF EXISTS public.notifications;

COMMIT;
