-- Rollback for 20261227_review_cycles.sql. Removes all review data.
BEGIN;

DROP TABLE IF EXISTS public.review_answers;
DROP TABLE IF EXISTS public.review_assignments;
-- Policies and functions reference each other, so drop dependents together.
DROP TABLE IF EXISTS public.review_participants CASCADE;
DROP TABLE IF EXISTS public.review_cycles CASCADE;

DROP FUNCTION IF EXISTS public.review_is_admin();
DROP FUNCTION IF EXISTS public.review_manages(TEXT);
DROP FUNCTION IF EXISTS public.review_can_see_cycle(UUID);
DROP FUNCTION IF EXISTS public.review_participant_started(UUID);
DROP FUNCTION IF EXISTS public.review_check_questions();
DROP FUNCTION IF EXISTS public.review_sync_auto(UUID);
DROP FUNCTION IF EXISTS public.review_notify_assigned(TEXT, UUID);
DROP FUNCTION IF EXISTS public.add_review_participants(UUID, TEXT[]);
DROP FUNCTION IF EXISTS public.open_review_cycle(UUID);
DROP FUNCTION IF EXISTS public.close_review_cycle(UUID);
DROP FUNCTION IF EXISTS public.release_review_cycle(UUID);
DROP FUNCTION IF EXISTS public.set_review_reviewer(UUID, TEXT, TEXT, BOOLEAN);
DROP FUNCTION IF EXISTS public.list_review_reviewers(UUID);
DROP FUNCTION IF EXISTS public.list_review_candidates(UUID);
DROP FUNCTION IF EXISTS public.my_review_tasks();
DROP FUNCTION IF EXISTS public.save_review(UUID, JSONB, BOOLEAN);
DROP FUNCTION IF EXISTS public.save_review_final(UUID, INTEGER, TEXT);
DROP FUNCTION IF EXISTS public.acknowledge_review(UUID);
DROP FUNCTION IF EXISTS public.review_overview();
DROP FUNCTION IF EXISTS public.get_review_results(UUID);
DROP FUNCTION IF EXISTS public.remind_review_reviewers(UUID);

COMMIT;
