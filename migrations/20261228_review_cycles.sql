-- ==================================================
-- Performance review cycles with 360 feedback
-- Date: 2026-12-27
-- Purpose:
-- - review_cycles, review_participants, review_assignments, review_answers
-- - Peer and direct-report feedback is anonymous: a reviewer reads only their
--   own rows; everyone else goes through checked SECURITY DEFINER functions.
-- - Status changes, answers, and final ratings are written only by functions.
-- Requires notifications core. Safe to re-run.
-- ==================================================

BEGIN;

CREATE TABLE IF NOT EXISTS public.review_cycles (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name          TEXT NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 120),
  period_start  DATE NOT NULL,
  period_end    DATE NOT NULL CHECK (period_end >= period_start),
  due_date      DATE NOT NULL,
  questions     JSONB NOT NULL,
  min_responses INTEGER NOT NULL DEFAULT 3 CHECK (min_responses BETWEEN 2 AND 20),
  status        TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'open', 'closed', 'released')),
  created_by    TEXT DEFAULT public.auth_employee_id(),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  opened_at     TIMESTAMPTZ,
  closed_at     TIMESTAMPTZ,
  released_at   TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS public.review_participants (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  cycle_id        UUID NOT NULL REFERENCES public.review_cycles(id) ON DELETE CASCADE,
  employee_id     TEXT NOT NULL REFERENCES public.employees(employee_id) ON DELETE CASCADE,
  final_rating    INTEGER CHECK (final_rating BETWEEN 1 AND 5),
  final_summary   TEXT CHECK (char_length(final_summary) <= 4000),
  released_at     TIMESTAMPTZ,
  acknowledged_at TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (cycle_id, employee_id)
);

CREATE TABLE IF NOT EXISTS public.review_assignments (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  participant_id       UUID NOT NULL REFERENCES public.review_participants(id) ON DELETE CASCADE,
  reviewer_employee_id TEXT NOT NULL REFERENCES public.employees(employee_id) ON DELETE CASCADE,
  relationship         TEXT NOT NULL CHECK (relationship IN ('self', 'manager', 'peer', 'report')),
  -- 'removed' instead of deleting, so a removed invite simply stops counting.
  status               TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'draft', 'submitted', 'removed')),
  submitted_at         TIMESTAMPTZ,
  UNIQUE (participant_id, reviewer_employee_id)
);

CREATE TABLE IF NOT EXISTS public.review_answers (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  assignment_id UUID NOT NULL REFERENCES public.review_assignments(id) ON DELETE CASCADE,
  question_key  TEXT NOT NULL,
  rating        INTEGER CHECK (rating BETWEEN 1 AND 5),
  comment       TEXT NOT NULL DEFAULT '' CHECK (char_length(comment) <= 2000),
  UNIQUE (assignment_id, question_key)
);

CREATE INDEX IF NOT EXISTS idx_review_participants_employee ON public.review_participants (employee_id);
CREATE INDEX IF NOT EXISTS idx_review_assignments_reviewer ON public.review_assignments (reviewer_employee_id);

-- --------------------------------------------------
-- Helpers used by policies and functions
-- --------------------------------------------------
CREATE OR REPLACE FUNCTION public.review_is_admin()
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT coalesce(is_superadmin() OR is_hr_user(), FALSE);
$$;

-- Direct manager only; never true for your own record.
CREATE OR REPLACE FUNCTION public.review_manages(p_employee TEXT)
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM employees e
    WHERE e.employee_id = p_employee
      AND e.manager_id = auth_employee_id()
      AND e.employee_id <> auth_employee_id()
  );
$$;

CREATE OR REPLACE FUNCTION public.review_can_see_cycle(p_cycle UUID)
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM review_participants p
    JOIN review_cycles c ON c.id = p.cycle_id
    WHERE p.cycle_id = p_cycle
      AND (
        (p.employee_id = auth_employee_id() AND p.released_at IS NOT NULL)
        OR review_manages(p.employee_id)
        OR (c.status <> 'draft' AND EXISTS (
          SELECT 1 FROM review_assignments a
          WHERE a.participant_id = p.id AND a.reviewer_employee_id = auth_employee_id() AND a.status <> 'removed'))
      )
  );
$$;

CREATE OR REPLACE FUNCTION public.review_participant_started(p_participant UUID)
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM review_participants p JOIN review_cycles c ON c.id = p.cycle_id
    WHERE p.id = p_participant AND c.status <> 'draft'
  );
$$;

CREATE OR REPLACE FUNCTION public.review_check_questions()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF jsonb_typeof(NEW.questions) IS DISTINCT FROM 'array'
     OR jsonb_array_length(NEW.questions) NOT BETWEEN 1 AND 20
     OR EXISTS (
       SELECT 1 FROM jsonb_array_elements(NEW.questions) q
       WHERE coalesce(btrim(q ->> 'key'), '') = '' OR coalesce(btrim(q ->> 'text'), '') = ''
     )
     OR (SELECT count(DISTINCT q ->> 'key') FROM jsonb_array_elements(NEW.questions) q)
        <> jsonb_array_length(NEW.questions) THEN
    RAISE EXCEPTION 'Invalid question set';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS review_cycles_questions ON public.review_cycles;
CREATE TRIGGER review_cycles_questions BEFORE INSERT OR UPDATE OF questions ON public.review_cycles
FOR EACH ROW EXECUTE FUNCTION public.review_check_questions();

-- Creates missing self and manager assignments and retires ones that no longer
-- fit the org chart. Only used while nothing has been answered for them.
CREATE OR REPLACE FUNCTION public.review_sync_auto(p_participant UUID)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_emp TEXT;
  v_mgr TEXT;
BEGIN
  SELECT p.employee_id, nullif(e.manager_id, p.employee_id) INTO v_emp, v_mgr
  FROM review_participants p JOIN employees e ON e.employee_id = p.employee_id
  WHERE p.id = p_participant;
  IF v_emp IS NULL THEN RETURN; END IF;

  UPDATE review_assignments a SET status = 'removed'
  WHERE a.participant_id = p_participant AND a.status <> 'submitted' AND (
    (a.relationship = 'manager' AND a.reviewer_employee_id IS DISTINCT FROM v_mgr)
    OR (a.relationship = 'peer' AND a.reviewer_employee_id IS NOT DISTINCT FROM v_mgr)
    OR (a.relationship = 'report' AND NOT EXISTS (
          SELECT 1 FROM employees e WHERE e.employee_id = a.reviewer_employee_id AND e.manager_id = v_emp))
  );

  INSERT INTO review_assignments (participant_id, reviewer_employee_id, relationship)
  VALUES (p_participant, v_emp, 'self')
  ON CONFLICT (participant_id, reviewer_employee_id) DO NOTHING;

  IF EXISTS (SELECT 1 FROM employees WHERE employee_id = v_mgr) THEN
    INSERT INTO review_assignments (participant_id, reviewer_employee_id, relationship)
    VALUES (p_participant, v_mgr, 'manager')
    ON CONFLICT (participant_id, reviewer_employee_id)
    DO UPDATE SET relationship = 'manager',
      status = CASE WHEN review_assignments.status = 'removed' THEN 'pending' ELSE review_assignments.status END;
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.review_notify_assigned(p_reviewer TEXT, p_cycle UUID)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  c review_cycles%ROWTYPE;
BEGIN
  SELECT * INTO c FROM review_cycles WHERE id = p_cycle;
  PERFORM notify_employee(p_reviewer, 'review_assigned', 'Performance reviews to complete',
    'You have reviews in "' || c.name || '", due ' || to_char(c.due_date, 'DD Mon YYYY') || '.',
    'records-reviews', c.id::text, 'review_open:' || c.id);
END;
$$;

-- --------------------------------------------------
-- Cycle lifecycle
-- --------------------------------------------------
CREATE OR REPLACE FUNCTION public.add_review_participants(p_cycle UUID, p_employee_ids TEXT[])
RETURNS INTEGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_id UUID;
  v_emp TEXT;
  v_count INTEGER := 0;
BEGIN
  IF NOT review_is_admin() THEN RAISE EXCEPTION 'Access denied'; END IF;
  PERFORM 1 FROM review_cycles WHERE id = p_cycle AND status = 'draft' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Participants can only be changed while the cycle is a draft'; END IF;

  FOR v_emp IN SELECT employee_id FROM employees WHERE employee_id = ANY(p_employee_ids) LOOP
    v_id := NULL;
    INSERT INTO review_participants (cycle_id, employee_id) VALUES (p_cycle, v_emp)
    ON CONFLICT (cycle_id, employee_id) DO NOTHING RETURNING id INTO v_id;
    IF v_id IS NOT NULL THEN
      PERFORM review_sync_auto(v_id);
      v_count := v_count + 1;
    END IF;
  END LOOP;
  RETURN v_count;
END;
$$;

CREATE OR REPLACE FUNCTION public.open_review_cycle(p_cycle UUID)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_id UUID;
  v_reviewer TEXT;
BEGIN
  IF NOT review_is_admin() THEN RAISE EXCEPTION 'Access denied'; END IF;
  PERFORM 1 FROM review_cycles WHERE id = p_cycle AND status = 'draft' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Only a draft cycle can be opened'; END IF;
  IF NOT EXISTS (SELECT 1 FROM review_participants WHERE cycle_id = p_cycle) THEN
    RAISE EXCEPTION 'Add participants before opening the cycle';
  END IF;

  FOR v_id IN SELECT id FROM review_participants WHERE cycle_id = p_cycle LOOP
    PERFORM review_sync_auto(v_id);
  END LOOP;
  UPDATE review_cycles SET status = 'open', opened_at = NOW() WHERE id = p_cycle;

  FOR v_reviewer IN
    SELECT DISTINCT a.reviewer_employee_id FROM review_assignments a
    JOIN review_participants p ON p.id = a.participant_id
    WHERE p.cycle_id = p_cycle AND a.status <> 'removed'
  LOOP
    PERFORM review_notify_assigned(v_reviewer, p_cycle);
  END LOOP;
END;
$$;

CREATE OR REPLACE FUNCTION public.close_review_cycle(p_cycle UUID)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT review_is_admin() THEN RAISE EXCEPTION 'Access denied'; END IF;
  UPDATE review_cycles SET status = 'closed', closed_at = NOW() WHERE id = p_cycle AND status = 'open';
  IF NOT FOUND THEN RAISE EXCEPTION 'Only an open cycle can be closed'; END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.release_review_cycle(p_cycle UUID)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  c review_cycles%ROWTYPE;
  v_missing INTEGER;
  p RECORD;
BEGIN
  IF NOT review_is_admin() THEN RAISE EXCEPTION 'Access denied'; END IF;
  SELECT * INTO c FROM review_cycles WHERE id = p_cycle AND status = 'closed' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Only a closed cycle can be released'; END IF;
  SELECT count(*) INTO v_missing FROM review_participants WHERE cycle_id = p_cycle AND final_rating IS NULL;
  IF v_missing > 0 THEN RAISE EXCEPTION '% participant(s) have no final rating yet', v_missing; END IF;

  UPDATE review_cycles SET status = 'released', released_at = NOW() WHERE id = p_cycle;
  UPDATE review_participants SET released_at = NOW() WHERE cycle_id = p_cycle;
  FOR p IN SELECT id, employee_id FROM review_participants WHERE cycle_id = p_cycle LOOP
    PERFORM notify_employee(p.employee_id, 'review_released', 'Your review result is available',
      'Results for "' || c.name || '" have been released.', 'records-reviews', p.id::text,
      'review_released:' || p.id);
  END LOOP;
END;
$$;

-- --------------------------------------------------
-- Reviewers (peers and direct reports)
-- HR: add while draft or open; remove unless already submitted.
-- Direct manager: add and remove while draft only, so that nothing about who has
-- answered can be learned by editing the list.
-- --------------------------------------------------
CREATE OR REPLACE FUNCTION public.set_review_reviewer(
  p_participant UUID, p_reviewer TEXT, p_relationship TEXT, p_invite BOOLEAN
)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_emp TEXT;
  v_cycle UUID;
  v_status TEXT;
  v_admin BOOLEAN := review_is_admin();
  v_reviewer employees%ROWTYPE;
  v_existing review_assignments%ROWTYPE;
BEGIN
  SELECT employee_id, cycle_id INTO v_emp, v_cycle FROM review_participants WHERE id = p_participant;
  IF v_emp IS NULL OR auth_employee_id() IS NULL OR v_emp = auth_employee_id()
     OR NOT (v_admin OR review_manages(v_emp)) THEN
    RAISE EXCEPTION 'Access denied';
  END IF;
  SELECT status INTO v_status FROM review_cycles WHERE id = v_cycle FOR SHARE;
  IF NOT (v_status = 'draft' OR (v_status = 'open' AND v_admin)) THEN
    RAISE EXCEPTION 'Reviewers can no longer be changed';
  END IF;

  SELECT * INTO v_existing FROM review_assignments
  WHERE participant_id = p_participant AND reviewer_employee_id = p_reviewer FOR UPDATE;

  IF NOT coalesce(p_invite, FALSE) THEN
    IF v_existing.id IS NULL OR v_existing.relationship NOT IN ('peer', 'report') THEN
      RAISE EXCEPTION 'Only peers and direct reports can be removed';
    END IF;
    IF v_existing.status = 'submitted' THEN RAISE EXCEPTION 'A submitted review cannot be removed'; END IF;
    UPDATE review_assignments SET status = 'removed' WHERE id = v_existing.id;
    RETURN;
  END IF;

  SELECT * INTO v_reviewer FROM employees WHERE employee_id = p_reviewer;
  IF v_reviewer.employee_id IS NULL OR p_reviewer = v_emp
     OR p_reviewer IS NOT DISTINCT FROM (SELECT manager_id FROM employees WHERE employee_id = v_emp) THEN
    RAISE EXCEPTION 'This person cannot be added';
  END IF;
  IF p_relationship = 'report' AND v_reviewer.manager_id IS DISTINCT FROM v_emp THEN
    RAISE EXCEPTION 'Not a direct report of this employee';
  ELSIF p_relationship = 'peer' AND v_reviewer.manager_id IS NOT DISTINCT FROM v_emp THEN
    RAISE EXCEPTION 'A direct report must be added as a direct report';
  ELSIF p_relationship IS NULL OR p_relationship NOT IN ('peer', 'report') THEN
    RAISE EXCEPTION 'Invalid relationship';
  END IF;
  IF v_existing.id IS NOT NULL AND v_existing.status <> 'removed' THEN
    RAISE EXCEPTION 'Already a reviewer';
  END IF;

  INSERT INTO review_assignments (participant_id, reviewer_employee_id, relationship)
  VALUES (p_participant, p_reviewer, p_relationship)
  ON CONFLICT (participant_id, reviewer_employee_id)
  DO UPDATE SET relationship = EXCLUDED.relationship, status = 'pending';
  IF v_status = 'open' THEN PERFORM review_notify_assigned(p_reviewer, v_cycle); END IF;
END;
$$;

-- Names of invited reviewers. The direct manager sees who is invited but not
-- whether a peer or report has answered.
CREATE OR REPLACE FUNCTION public.list_review_reviewers(p_participant UUID)
RETURNS TABLE (reviewer_employee_id TEXT, reviewer_name TEXT, relationship TEXT, status TEXT)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
#variable_conflict use_column
DECLARE
  v_emp TEXT;
  v_admin BOOLEAN := review_is_admin();
BEGIN
  SELECT p.employee_id INTO v_emp FROM review_participants p WHERE p.id = p_participant;
  IF v_emp IS NULL OR auth_employee_id() IS NULL OR v_emp = auth_employee_id()
     OR NOT (v_admin OR review_manages(v_emp)) THEN
    RAISE EXCEPTION 'Access denied';
  END IF;
  RETURN QUERY
    SELECT a.reviewer_employee_id, e.name::text, a.relationship,
           CASE WHEN v_admin OR a.relationship IN ('self', 'manager') THEN a.status END
    FROM review_assignments a JOIN employees e ON e.employee_id = a.reviewer_employee_id
    WHERE a.participant_id = p_participant AND a.status <> 'removed'
    ORDER BY array_position(ARRAY['self', 'manager', 'peer', 'report'], a.relationship), e.name;
END;
$$;

CREATE OR REPLACE FUNCTION public.list_review_candidates(p_participant UUID)
RETURNS TABLE (employee_id TEXT, name TEXT, department TEXT, relationship TEXT)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
#variable_conflict use_column
DECLARE
  v_emp TEXT;
  v_mgr TEXT;
BEGIN
  SELECT p.employee_id, e.manager_id INTO v_emp, v_mgr
  FROM review_participants p JOIN employees e ON e.employee_id = p.employee_id
  WHERE p.id = p_participant;
  IF v_emp IS NULL OR auth_employee_id() IS NULL OR v_emp = auth_employee_id()
     OR NOT (review_is_admin() OR review_manages(v_emp)) THEN
    RAISE EXCEPTION 'Access denied';
  END IF;
  RETURN QUERY
    SELECT e.employee_id, e.name::text, e.department::text,
           CASE WHEN e.manager_id = v_emp THEN 'report' ELSE 'peer' END
    FROM employees e
    WHERE e.employee_id <> v_emp AND e.employee_id IS DISTINCT FROM v_mgr
      AND NOT EXISTS (SELECT 1 FROM review_assignments a
        WHERE a.participant_id = p_participant AND a.reviewer_employee_id = e.employee_id AND a.status <> 'removed')
    ORDER BY e.name;
END;
$$;

-- --------------------------------------------------
-- Reviewer: tasks and answers
-- --------------------------------------------------
CREATE OR REPLACE FUNCTION public.my_review_tasks()
RETURNS TABLE (
  assignment_id UUID, relationship TEXT, status TEXT, subject_name TEXT,
  cycle_name TEXT, cycle_status TEXT, due_date DATE, questions JSONB
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT a.id, a.relationship, a.status, e.name::text, c.name, c.status, c.due_date, c.questions
  FROM review_assignments a
  JOIN review_participants p ON p.id = a.participant_id
  JOIN review_cycles c ON c.id = p.cycle_id
  JOIN employees e ON e.employee_id = p.employee_id
  WHERE a.reviewer_employee_id = auth_employee_id()
    AND a.status <> 'removed' AND c.status <> 'draft'
  ORDER BY (c.status = 'open') DESC, c.due_date DESC, e.name;
$$;

-- p_answers: [{"question_key": "...", "rating": 1-5 or null, "comment": "..."}]
CREATE OR REPLACE FUNCTION public.save_review(p_assignment UUID, p_answers JSONB, p_submit BOOLEAN)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  a review_assignments%ROWTYPE;
  c review_cycles%ROWTYPE;
  item JSONB;
  v_key TEXT;
BEGIN
  SELECT * INTO a FROM review_assignments
  WHERE id = p_assignment AND reviewer_employee_id = auth_employee_id() AND status <> 'removed' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Access denied'; END IF;
  SELECT cy.* INTO c FROM review_cycles cy
  JOIN review_participants p ON p.cycle_id = cy.id WHERE p.id = a.participant_id FOR SHARE OF cy;
  IF c.status <> 'open' THEN RAISE EXCEPTION 'This review cycle is not open'; END IF;
  IF a.status = 'submitted' THEN RAISE EXCEPTION 'This review was already submitted'; END IF;
  IF jsonb_typeof(p_answers) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Invalid answers'; END IF;

  FOR item IN SELECT * FROM jsonb_array_elements(p_answers) LOOP
    v_key := item ->> 'question_key';
    IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(c.questions) q WHERE q ->> 'key' = v_key) THEN
      RAISE EXCEPTION 'Unknown question';
    END IF;
    IF item ->> 'rating' IS NOT NULL AND item ->> 'rating' !~ '^[1-5]$' THEN
      RAISE EXCEPTION 'Rating must be 1 to 5';
    END IF;
    INSERT INTO review_answers (assignment_id, question_key, rating, comment)
    VALUES (a.id, v_key, (item ->> 'rating')::int, btrim(coalesce(item ->> 'comment', '')))
    ON CONFLICT (assignment_id, question_key)
    DO UPDATE SET rating = EXCLUDED.rating, comment = EXCLUDED.comment;
  END LOOP;

  IF coalesce(p_submit, FALSE) AND EXISTS (
    SELECT 1 FROM jsonb_array_elements(c.questions) q
    WHERE NOT EXISTS (SELECT 1 FROM review_answers r
      WHERE r.assignment_id = a.id AND r.question_key = q ->> 'key' AND r.rating IS NOT NULL)
  ) THEN
    RAISE EXCEPTION 'Rate every question before submitting';
  END IF;

  UPDATE review_assignments
  SET status = CASE WHEN p_submit THEN 'submitted' ELSE 'draft' END,
      submitted_at = CASE WHEN p_submit THEN NOW() END
  WHERE id = a.id;
END;
$$;

-- --------------------------------------------------
-- Final rating, acknowledgement, progress, results, reminders
-- --------------------------------------------------
CREATE OR REPLACE FUNCTION public.save_review_final(p_participant UUID, p_rating INTEGER, p_summary TEXT)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_emp TEXT;
  v_status TEXT;
BEGIN
  SELECT employee_id INTO v_emp FROM review_participants WHERE id = p_participant;
  IF v_emp IS NULL OR auth_employee_id() IS NULL OR v_emp = auth_employee_id()
     OR NOT (review_is_admin() OR review_manages(v_emp)) THEN
    RAISE EXCEPTION 'Access denied';
  END IF;
  SELECT c.status INTO v_status FROM review_cycles c
  JOIN review_participants p ON p.cycle_id = c.id WHERE p.id = p_participant FOR SHARE OF c;
  IF v_status <> 'closed' THEN
    RAISE EXCEPTION 'The final review can only be written after closing and before release';
  END IF;
  IF p_rating IS NULL OR p_rating NOT BETWEEN 1 AND 5 OR coalesce(btrim(p_summary), '') = '' THEN
    RAISE EXCEPTION 'A rating from 1 to 5 and a summary are required';
  END IF;
  UPDATE review_participants SET final_rating = p_rating, final_summary = btrim(p_summary) WHERE id = p_participant;
END;
$$;

CREATE OR REPLACE FUNCTION public.acknowledge_review(p_participant UUID)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  UPDATE review_participants SET acknowledged_at = NOW()
  WHERE id = p_participant AND employee_id = auth_employee_id()
    AND released_at IS NOT NULL AND acknowledged_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'Nothing to acknowledge'; END IF;
END;
$$;

-- HR/superadmin: every participant. Others: their direct reports.
CREATE OR REPLACE FUNCTION public.review_overview()
RETURNS TABLE (
  participant_id UUID, cycle_id UUID, employee_id TEXT, employee_name TEXT, department TEXT,
  is_my_report BOOLEAN, final_rating INTEGER, final_summary TEXT,
  released_at TIMESTAMPTZ, acknowledged_at TIMESTAMPTZ,
  self_status TEXT, manager_status TEXT, peer_invited INTEGER, report_invited INTEGER,
  total INTEGER, submitted INTEGER
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT p.id, p.cycle_id, p.employee_id, e.name::text, e.department::text,
         review_manages(p.employee_id),
         CASE WHEN p.employee_id <> auth_employee_id() OR p.released_at IS NOT NULL THEN p.final_rating END,
         CASE WHEN p.employee_id <> auth_employee_id() OR p.released_at IS NOT NULL THEN p.final_summary END,
         p.released_at, p.acknowledged_at,
         CASE WHEN p.employee_id <> auth_employee_id() THEN s.self_status END,
         CASE WHEN p.employee_id <> auth_employee_id() THEN s.manager_status END,
         s.peer_invited, s.report_invited,
         -- Totals include peer/report submissions, so HR only.
         CASE WHEN review_is_admin() AND p.employee_id <> auth_employee_id() THEN s.total END,
         CASE WHEN review_is_admin() AND p.employee_id <> auth_employee_id() THEN s.submitted END
  FROM review_participants p
  JOIN employees e ON e.employee_id = p.employee_id
  CROSS JOIN LATERAL (
    SELECT max(a.status) FILTER (WHERE a.relationship = 'self') AS self_status,
           max(a.status) FILTER (WHERE a.relationship = 'manager') AS manager_status,
           (count(*) FILTER (WHERE a.relationship = 'peer'))::int AS peer_invited,
           (count(*) FILTER (WHERE a.relationship = 'report'))::int AS report_invited,
           count(*)::int AS total,
           (count(*) FILTER (WHERE a.status = 'submitted'))::int AS submitted
    FROM review_assignments a WHERE a.participant_id = p.id AND a.status <> 'removed'
  ) s
  WHERE review_is_admin() OR review_manages(p.employee_id)
  ORDER BY e.name;
$$;

-- HR/superadmin any time, direct manager once closed, participant once released.
-- Peer and report groups are omitted while the cycle is open or under the minimum, and no overall
-- figure is returned, so a hidden group cannot be worked out by subtraction.
CREATE OR REPLACE FUNCTION public.get_review_results(participant_id UUID)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  p review_participants%ROWTYPE;
  c review_cycles%ROWTYPE;
  v_me TEXT := auth_employee_id();
  v_group TEXT;
  v_count INTEGER;
  v_groups JSONB := '{}'::jsonb;
  v_hidden JSONB := '[]'::jsonb;
  v_answers JSONB;
  v_kpi NUMERIC;
BEGIN
  SELECT * INTO p FROM review_participants rp WHERE rp.id = get_review_results.participant_id;
  IF p.id IS NULL OR v_me IS NULL THEN RAISE EXCEPTION 'Access denied'; END IF;
  SELECT * INTO c FROM review_cycles WHERE id = p.cycle_id;

  -- Your own result follows the participant rule even if you are HR.
  IF p.employee_id = v_me THEN
    IF p.released_at IS NULL THEN RAISE EXCEPTION 'Access denied'; END IF;
  ELSIF NOT (review_is_admin() OR (review_manages(p.employee_id) AND c.status IN ('closed', 'released'))) THEN
    RAISE EXCEPTION 'Access denied';
  END IF;

  FOREACH v_group IN ARRAY ARRAY['self', 'manager', 'peer', 'report'] LOOP
    SELECT count(*) FILTER (WHERE a.status = 'submitted') INTO v_count
    FROM review_assignments a
    WHERE a.participant_id = p.id AND a.relationship = v_group AND a.status <> 'removed'
    HAVING count(*) > 0;
    CONTINUE WHEN v_count IS NULL;
    -- While open, HR could compare results before and after each submission and
    -- learn who gave which rating, so anonymous groups stay hidden until closing.
    IF (v_group IN ('peer', 'report') AND (c.status = 'open' OR v_count < c.min_responses)) OR v_count < 1 THEN
      v_hidden := v_hidden || to_jsonb(v_group);
      CONTINUE;
    END IF;
    -- Comments are sorted by their own text, so the order says nothing about authors.
    SELECT jsonb_object_agg(q.question_key, jsonb_build_object('average', q.average, 'comments', q.comments))
    INTO v_answers
    FROM (
      SELECT r.question_key, round(avg(r.rating), 2) AS average,
             coalesce(jsonb_agg(r.comment ORDER BY r.comment) FILTER (WHERE r.comment <> ''), '[]'::jsonb) AS comments
      FROM review_answers r JOIN review_assignments a ON a.id = r.assignment_id
      WHERE a.participant_id = p.id AND a.relationship = v_group AND a.status = 'submitted'
      GROUP BY r.question_key
    ) q;
    v_groups := v_groups || jsonb_build_object(v_group,
      jsonb_build_object('count', v_count, 'answers', coalesce(v_answers, '{}'::jsonb)));
  END LOOP;

  SELECT round(avg(s.total_score), 2) INTO v_kpi FROM employee_performance_scores s
  WHERE s.employee_id = p.employee_id AND s.score_type = 'kpi_weighted'
    AND s.period BETWEEN to_char(c.period_start, 'YYYY-MM') AND to_char(c.period_end, 'YYYY-MM');

  RETURN jsonb_build_object(
    'cycle_name', c.name, 'cycle_status', c.status, 'questions', c.questions,
    'min_responses', c.min_responses, 'groups', v_groups, 'hidden_groups', v_hidden,
    'kpi_average', v_kpi, 'final_rating', p.final_rating, 'final_summary', p.final_summary,
    'released_at', p.released_at, 'acknowledged_at', p.acknowledged_at
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.remind_review_reviewers(p_cycle UUID)
RETURNS INTEGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  c review_cycles%ROWTYPE;
  v_reviewer TEXT;
  v_count INTEGER := 0;
  v_key TEXT := 'review_remind:' || CURRENT_DATE;
BEGIN
  IF NOT review_is_admin() THEN RAISE EXCEPTION 'Access denied'; END IF;
  SELECT * INTO c FROM review_cycles WHERE id = p_cycle AND status = 'open' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Reminders can only be sent while the cycle is open'; END IF;

  FOR v_reviewer IN
    SELECT DISTINCT a.reviewer_employee_id FROM review_assignments a
    JOIN review_participants p ON p.id = a.participant_id
    WHERE p.cycle_id = p_cycle AND a.status IN ('pending', 'draft')
      AND NOT EXISTS (SELECT 1 FROM notifications n
        WHERE n.recipient_employee_id = a.reviewer_employee_id AND n.dedupe_key = v_key)
  LOOP
    PERFORM notify_employee(v_reviewer, 'review_reminder', 'Reminder: performance reviews pending',
      'You still have unsubmitted reviews in "' || c.name || '", due ' || to_char(c.due_date, 'DD Mon YYYY') || '.',
      'records-reviews', c.id::text, v_key);
    v_count := v_count + 1;
  END LOOP;
  RETURN v_count;
END;
$$;

-- --------------------------------------------------
-- RLS and grants
-- --------------------------------------------------
ALTER TABLE public.review_cycles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.review_participants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.review_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.review_answers ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Read review cycles" ON public.review_cycles;
CREATE POLICY "Read review cycles" ON public.review_cycles FOR SELECT TO authenticated
USING (review_is_admin() OR review_can_see_cycle(id));

DROP POLICY IF EXISTS "HR create draft cycles" ON public.review_cycles;
CREATE POLICY "HR create draft cycles" ON public.review_cycles FOR INSERT TO authenticated
WITH CHECK (review_is_admin() AND status = 'draft');

DROP POLICY IF EXISTS "HR edit draft cycles" ON public.review_cycles;
CREATE POLICY "HR edit draft cycles" ON public.review_cycles FOR UPDATE TO authenticated
USING (review_is_admin() AND status = 'draft')
WITH CHECK (review_is_admin() AND status = 'draft');

DROP POLICY IF EXISTS "HR delete draft cycles" ON public.review_cycles;
CREATE POLICY "HR delete draft cycles" ON public.review_cycles FOR DELETE TO authenticated
USING (review_is_admin() AND status = 'draft');

DROP POLICY IF EXISTS "Read review participants" ON public.review_participants;
CREATE POLICY "Read review participants" ON public.review_participants FOR SELECT TO authenticated
USING (
  (review_is_admin() AND (employee_id <> auth_employee_id() OR NOT review_participant_started(id)))
  OR review_manages(employee_id)
  OR (employee_id = auth_employee_id() AND released_at IS NOT NULL)
);

DROP POLICY IF EXISTS "HR remove draft participants" ON public.review_participants;
CREATE POLICY "HR remove draft participants" ON public.review_participants FOR DELETE TO authenticated
USING (review_is_admin() AND NOT review_participant_started(id));

DROP POLICY IF EXISTS "Read own review assignments" ON public.review_assignments;
CREATE POLICY "Read own review assignments" ON public.review_assignments FOR SELECT TO authenticated
USING (reviewer_employee_id = auth_employee_id() AND status <> 'removed'
  AND review_participant_started(participant_id));

DROP POLICY IF EXISTS "Read own review answers" ON public.review_answers;
CREATE POLICY "Read own review answers" ON public.review_answers FOR SELECT TO authenticated
USING (EXISTS (
  SELECT 1 FROM public.review_assignments a
  WHERE a.id = review_answers.assignment_id AND a.reviewer_employee_id = auth_employee_id()
));

REVOKE ALL ON public.review_cycles, public.review_participants, public.review_assignments, public.review_answers
  FROM PUBLIC, anon, authenticated;
-- Table grants follow the repo's bootstrap grant audit; RLS is what limits writes.
-- No policy allows writing answers or assignments, or inserting/updating
-- participants, and cycle policies only allow rows that are and stay 'draft'.
GRANT SELECT, INSERT, UPDATE, DELETE ON public.review_cycles TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.review_participants TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.review_answers TO authenticated;
GRANT SELECT ON public.review_assignments TO authenticated;

REVOKE ALL ON FUNCTION
  public.review_check_questions(), public.review_sync_auto(UUID), public.review_notify_assigned(TEXT, UUID)
  FROM PUBLIC, anon, authenticated;

DO $$
DECLARE
  fn TEXT;
BEGIN
  FOREACH fn IN ARRAY ARRAY[
    'review_is_admin()', 'review_manages(text)', 'review_can_see_cycle(uuid)', 'review_participant_started(uuid)',
    'add_review_participants(uuid, text[])', 'open_review_cycle(uuid)', 'close_review_cycle(uuid)',
    'release_review_cycle(uuid)', 'set_review_reviewer(uuid, text, text, boolean)',
    'list_review_reviewers(uuid)', 'list_review_candidates(uuid)', 'my_review_tasks()',
    'save_review(uuid, jsonb, boolean)', 'save_review_final(uuid, integer, text)', 'acknowledge_review(uuid)',
    'review_overview()', 'get_review_results(uuid)', 'remind_review_reviewers(uuid)'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM PUBLIC, anon', fn);
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO authenticated', fn);
  END LOOP;
END $$;

COMMIT;
