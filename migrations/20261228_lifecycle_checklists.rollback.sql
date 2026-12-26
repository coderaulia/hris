-- Rollback: remove onboarding/offboarding checklists.
-- WARNING: destroys all checklist templates, processes and tasks.

BEGIN;

DROP TABLE IF EXISTS public.lifecycle_tasks;
DROP TABLE IF EXISTS public.lifecycle_process_private;
DROP TABLE IF EXISTS public.lifecycle_processes;
DROP TABLE IF EXISTS public.lifecycle_template_tasks;
DROP TABLE IF EXISTS public.lifecycle_templates;

DROP FUNCTION IF EXISTS public.start_lifecycle_process(TEXT, TEXT, UUID, DATE, TEXT, BOOLEAN);
DROP FUNCTION IF EXISTS public.lifecycle_start_internal(TEXT, TEXT, UUID, DATE, TEXT, TEXT, BOOLEAN);
DROP FUNCTION IF EXISTS public.lifecycle_after_share();
DROP FUNCTION IF EXISTS public.lifecycle_after_task();
DROP FUNCTION IF EXISTS public.lifecycle_notify_assignee(UUID, TEXT);
DROP FUNCTION IF EXISTS public.lifecycle_name_assignee();
DROP FUNCTION IF EXISTS public.lifecycle_guard_task();
DROP FUNCTION IF EXISTS public.lifecycle_guard_process();
DROP FUNCTION IF EXISTS public.lifecycle_task_access(UUID, TEXT, BOOLEAN);
DROP FUNCTION IF EXISTS public.lifecycle_manages_process(UUID);
DROP FUNCTION IF EXISTS public.lifecycle_has_task(UUID, TEXT);
DROP FUNCTION IF EXISTS public.lifecycle_is_team(TEXT);
DROP FUNCTION IF EXISTS public.lifecycle_can_manage(TEXT, BOOLEAN);

COMMIT;
