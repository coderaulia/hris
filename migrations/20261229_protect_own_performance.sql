-- ==================================================
-- Protect KPI, assessment, and training records from their own subject
-- Date: 2026-12-29
-- Requires: 20261228_protect_own_reviews.sql (can_write_review_of)
-- Purpose: through the API an employee could rewrite their own KPI results,
-- scores, manager assessment, and training status. Superadmin is exempt.
--   Own KPI results    : add only, one per KPI and period. The database sets
--                        the target and computes the score.
--   Own scores         : read only.
--   Own assessment     : self assessment only.
--   Own training       : request ('pending') or withdraw a request.
--   Own KPI targets    : request ('pending') only.
--   Own profile fields : position, seniority, join date, job level, KPI
--                        targets, and warning letter status are read only.
-- Safe to re-run.
-- ==================================================

BEGIN;

-- Training requests need their own status; the app had no way to store one.
ALTER TABLE public.employee_training_records DROP CONSTRAINT IF EXISTS employee_training_records_status_check;
ALTER TABLE public.employee_training_records ADD CONSTRAINT employee_training_records_status_check
  CHECK (status IN ('pending', 'planned', 'ongoing', 'completed', 'approved'));

DO $$
DECLARE
  p RECORD;
BEGIN
  FOR p IN
    SELECT * FROM (VALUES
      ('kpi_records', 'update', 'can_write_review_of(employee_id)'),
      ('kpi_records', 'delete', 'can_write_review_of(employee_id)'),
      ('employee_performance_scores', 'insert', 'can_write_review_of(employee_id)'),
      ('employee_performance_scores', 'update', 'can_write_review_of(employee_id)'),
      ('employee_performance_scores', 'delete', 'can_write_review_of(employee_id)'),
      ('employee_assessments', 'insert', 'can_write_review_of(employee_id) OR assessment_type = ''self'''),
      ('employee_assessments', 'update', 'can_write_review_of(employee_id) OR assessment_type = ''self'''),
      ('employee_assessments', 'delete', 'can_write_review_of(employee_id)'),
      ('employee_assessment_scores', 'insert', 'EXISTS (SELECT 1 FROM public.employee_assessments a WHERE a.id = assessment_id AND (can_write_review_of(a.employee_id) OR a.assessment_type = ''self''))'),
      ('employee_assessment_scores', 'update', 'EXISTS (SELECT 1 FROM public.employee_assessments a WHERE a.id = assessment_id AND (can_write_review_of(a.employee_id) OR a.assessment_type = ''self''))'),
      ('employee_assessment_scores', 'delete', 'EXISTS (SELECT 1 FROM public.employee_assessments a WHERE a.id = assessment_id AND (can_write_review_of(a.employee_id) OR a.assessment_type = ''self''))'),
      ('employee_assessment_history', 'insert', 'can_write_review_of(employee_id)'),
      ('employee_assessment_history', 'update', 'can_write_review_of(employee_id)'),
      ('employee_assessment_history', 'delete', 'can_write_review_of(employee_id)'),
      ('employee_training_records', 'insert', 'can_write_review_of(employee_id) OR status = ''pending'''),
      ('employee_training_records', 'update', 'can_write_review_of(employee_id)'),
      ('employee_training_records', 'delete', 'can_write_review_of(employee_id) OR status = ''pending'''),
      ('employee_kpi_target_versions', 'insert', 'can_write_review_of(employee_id) OR status = ''pending'''),
      ('employee_kpi_target_versions', 'update', 'can_write_review_of(employee_id)')
    ) AS v(table_name, op, rule)
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', 'No own ' || p.op, p.table_name);
    EXECUTE format('CREATE POLICY %I ON public.%I AS RESTRICTIVE FOR %s TO authenticated %s',
      'No own ' || p.op, p.table_name, upper(p.op),
      CASE p.op
        WHEN 'insert' THEN format('WITH CHECK (%s)', p.rule)
        WHEN 'update' THEN format('USING (%s) WITH CHECK (%s)', p.rule, p.rule)
        ELSE format('USING (%s)', p.rule)
      END);
  END LOOP;
END $$;

-- --------------------------------------------------
-- Own KPI result: the database sets everything except the value and notes.
-- Target resolution mirrors getEmployeeKpiTargetResolution() in targets.js.
-- --------------------------------------------------
CREATE OR REPLACE FUNCTION public.stamp_own_kpi_record()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_target_version public.employee_kpi_target_versions;
  v_definition_version public.kpi_definition_versions;
  v_definition public.kpi_definitions;
  v_store JSONB;
  v_legacy TEXT;
  v_numeric CONSTANT TEXT := '^-?[0-9]+(\.[0-9]+)?$';
BEGIN
  IF can_write_review_of(NEW.employee_id) THEN
    RETURN NEW;
  END IF;

  IF NEW.period !~ '^\d{4}-(0[1-9]|1[0-2])$' THEN
    RAISE EXCEPTION 'The period must be written as YYYY-MM.';
  END IF;
  IF NEW.value IS NULL OR NEW.value = 'NaN'::numeric THEN
    RAISE EXCEPTION 'Enter a numeric KPI value.';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('own-kpi:' || NEW.employee_id));
  IF EXISTS (
    SELECT 1 FROM public.kpi_records r
    WHERE r.employee_id = NEW.employee_id AND r.kpi_id = NEW.kpi_id AND r.period = NEW.period
  ) THEN
    RAISE EXCEPTION 'A result for this KPI and period already exists. Ask your manager to correct it.';
  END IF;

  SELECT * INTO v_definition FROM public.kpi_definitions WHERE id = NEW.kpi_id;
  SELECT * INTO v_definition_version FROM public.kpi_definition_versions
  WHERE kpi_definition_id = NEW.kpi_id AND status = 'approved'
    AND (effective_period !~ '^\d{4}-(0[1-9]|1[0-2])$' OR effective_period <= NEW.period)
  ORDER BY CASE WHEN effective_period ~ '^\d{4}-(0[1-9]|1[0-2])$' THEN effective_period ELSE '0000-00' END DESC,
           version_no DESC, coalesce(requested_at, created_at) DESC
  LIMIT 1;

  SELECT * INTO v_target_version FROM public.employee_kpi_target_versions
  WHERE employee_id = NEW.employee_id AND kpi_id = NEW.kpi_id AND status = 'approved'
    AND (effective_period !~ '^\d{4}-(0[1-9]|1[0-2])$' OR effective_period <= NEW.period)
  ORDER BY CASE WHEN effective_period ~ '^\d{4}-(0[1-9]|1[0-2])$' THEN effective_period ELSE '0000-00' END DESC,
           version_no DESC, coalesce(requested_at, created_at) DESC
  LIMIT 1;

  NEW.target_snapshot := v_target_version.target_value;
  -- An approved "clear override" (null target) skips the older per-employee targets.
  IF NEW.target_snapshot IS NULL AND v_target_version.id IS NULL THEN
    SELECT coalesce(e.kpi_targets::jsonb, '{}'::jsonb) INTO v_store
    FROM public.employees e WHERE e.employee_id = NEW.employee_id;
    IF v_store ? 'default' OR v_store ? 'monthly' THEN
      v_legacy := coalesce(v_store #>> ARRAY['monthly', NEW.period, NEW.kpi_id::text],
                           v_store #>> ARRAY['default', NEW.kpi_id::text]);
    ELSE
      v_legacy := v_store ->> NEW.kpi_id::text;
    END IF;
    IF v_legacy ~ v_numeric THEN
      NEW.target_snapshot := v_legacy::numeric;
    END IF;
  END IF;
  IF NEW.target_snapshot IS NULL THEN
    NEW.target_snapshot := coalesce(
      v_definition_version.target,
      CASE WHEN coalesce(v_definition.approval_status, 'approved') = 'approved' THEN v_definition.target END,
      0);
  END IF;

  NEW.kpi_name_snapshot := btrim(coalesce(v_definition_version.name, v_definition.name, ''));
  NEW.kpi_unit_snapshot := btrim(coalesce(v_definition_version.unit, v_definition.unit, ''));
  NEW.kpi_category_snapshot := btrim(coalesce(v_definition_version.category, v_definition.category, 'General'));
  NEW.definition_version_id := v_definition_version.id;
  NEW.target_version_id := v_target_version.id;
  NEW.submitted_by := NEW.employee_id;
  NEW.updated_by := NEW.employee_id;
  NEW.submitted_at := NOW();
  NEW.created_at := NOW();
  NEW.updated_at := NOW();
  RETURN NEW;
END;
$$;

-- Same arithmetic as calculateEmployeeWeightedKpiScore() in kpi.js.
CREATE OR REPLACE FUNCTION public.recompute_kpi_score(p_employee_id TEXT, p_period TEXT)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_profile public.kpi_weight_profiles;
  v_total NUMERIC;
  v_count INTEGER;
  v_score NUMERIC;
  v_items JSONB;
BEGIN
  SELECT w.* INTO v_profile
  FROM public.kpi_weight_profiles w
  JOIN public.employees e ON e.employee_id = p_employee_id
  WHERE w.active IS NOT FALSE
    AND (btrim(coalesce(w.department, '')) = '' OR btrim(w.department) = btrim(coalesce(e.department, '')))
    AND (btrim(coalesce(w.position, '')) = '' OR btrim(w.position) = btrim(coalesce(e.position, '')))
  ORDER BY (btrim(coalesce(w.position, '')) <> '')::int * 2 + (btrim(coalesce(w.department, '')) <> '')::int DESC,
           coalesce(w.updated_at, w.created_at) DESC
  LIMIT 1;

  WITH metrics AS (
    SELECT r.kpi_id, r.period, r.value, r.target_snapshot AS target,
           r.value / r.target_snapshot * 100 AS achievement,
           greatest(coalesce((SELECT i.weight_pct FROM public.kpi_weight_items i
                              WHERE i.profile_id = v_profile.id AND i.kpi_id = r.kpi_id LIMIT 1), 0), 0) AS weight
    FROM public.kpi_records r
    WHERE r.employee_id = p_employee_id AND r.period = p_period AND r.target_snapshot > 0
  ), totals AS (
    SELECT count(*) AS n, coalesce(sum(weight), 0) AS total FROM metrics
  ), shares AS (
    SELECT m.*, CASE WHEN t.total > 0 THEN m.weight / t.total ELSE 1.0 / t.n END AS share,
           CASE WHEN t.total > 0 THEN m.weight ELSE 100.0 / t.n END AS shown_weight
    FROM metrics m CROSS JOIN totals t
  )
  SELECT (SELECT total FROM totals), (SELECT n FROM totals),
         coalesce(round(sum(achievement * share), 2), 0),
         coalesce(jsonb_agg(jsonb_build_object(
           'kpi_id', kpi_id, 'period', period, 'value', value, 'target', target,
           'achievement_pct', achievement, 'weight_pct', round(shown_weight, 2),
           'normalized_weight_pct', round(share * 100, 2), 'contribution', round(achievement * share, 2)
         )), '[]'::jsonb)
  INTO v_total, v_count, v_score, v_items
  FROM shares;

  IF v_count = 0 THEN
    v_profile := NULL;
  END IF;

  INSERT INTO public.employee_performance_scores
    (employee_id, period, score_type, total_score, detail, calculated_by, calculated_at)
  VALUES (p_employee_id, p_period, 'kpi_weighted', v_score,
          jsonb_build_object('weighted', coalesce(v_total, 0) > 0, 'metric_count', v_count,
            'profile_id', v_profile.id, 'profile_name', coalesce(v_profile.profile_name, ''), 'items', v_items),
          auth_employee_id(), NOW())
  ON CONFLICT (employee_id, period, score_type) DO UPDATE
    SET total_score = EXCLUDED.total_score, detail = EXCLUDED.detail,
        calculated_by = EXCLUDED.calculated_by, calculated_at = EXCLUDED.calculated_at;
END;
$$;

CREATE OR REPLACE FUNCTION public.score_own_kpi_record()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT can_write_review_of(NEW.employee_id) THEN
    PERFORM recompute_kpi_score(NEW.employee_id, NEW.period);
  END IF;
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.stamp_own_kpi_record(), public.score_own_kpi_record(),
  public.recompute_kpi_score(TEXT, TEXT) FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_stamp_own_kpi_record ON public.kpi_records;
CREATE TRIGGER trg_stamp_own_kpi_record BEFORE INSERT ON public.kpi_records
FOR EACH ROW EXECUTE FUNCTION public.stamp_own_kpi_record();

DROP TRIGGER IF EXISTS trg_score_own_kpi_record ON public.kpi_records;
CREATE TRIGGER trg_score_own_kpi_record AFTER INSERT ON public.kpi_records
FOR EACH ROW EXECUTE FUNCTION public.score_own_kpi_record();

-- --------------------------------------------------
-- Own profile fields that feed KPI, assessment, and disciplinary results
-- --------------------------------------------------
CREATE OR REPLACE FUNCTION public.guard_employee_sensitive_update()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF NOT is_superadmin() THEN
    IF NEW.role IS DISTINCT FROM OLD.role
       OR NEW.department IS DISTINCT FROM OLD.department
       OR NEW.manager_id IS DISTINCT FROM OLD.manager_id
       OR NEW.auth_email IS DISTINCT FROM OLD.auth_email
       OR NEW.auth_id IS DISTINCT FROM OLD.auth_id THEN
      RAISE EXCEPTION 'Access denied: sensitive employee fields are superadmin-only.';
    END IF;
    IF OLD.employee_id = auth_employee_id() AND (
         coalesce(NEW.position, '') <> coalesce(OLD.position, '')
         OR coalesce(NEW.seniority, '') <> coalesce(OLD.seniority, '')
         OR coalesce(NEW.job_level, '') <> coalesce(OLD.job_level, '')
         OR NEW.join_date IS DISTINCT FROM OLD.join_date
         OR coalesce(NEW.kpi_targets::jsonb, '{}'::jsonb) <> coalesce(OLD.kpi_targets::jsonb, '{}'::jsonb)
         OR coalesce(NEW.active_sp_level, '') <> coalesce(OLD.active_sp_level, '')
         OR NEW.active_sp_until IS DISTINCT FROM OLD.active_sp_until
         OR coalesce(NEW.active_sp_reason, '') <> coalesce(OLD.active_sp_reason, '')
       ) THEN
      RAISE EXCEPTION 'Access denied: you cannot change this field on your own record.';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

COMMIT;
