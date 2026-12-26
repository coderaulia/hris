-- ==================================================
-- Dashboard open hires count
-- Date: 2026-12-27
-- Purpose:
-- dashboard_open_hires_count() read a non-existent planned_hires table, so it
-- always returned 0. It now counts unfilled openings on approved headcount
-- requests, the same way recruitment_pipeline_overview.remaining_openings does.
-- SECURITY DEFINER, so scope is enforced here: superadmin/HR/director see all,
-- managers their own department, everyone else 0.
-- Safe to re-run.
-- ==================================================

BEGIN;

CREATE OR REPLACE FUNCTION public.dashboard_open_hires_count()
RETURNS BIGINT
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(SUM(GREATEST(hr.requested_count - COALESCE(h.hired, 0), 0)), 0)::BIGINT
  FROM public.headcount_requests hr
  LEFT JOIN (
    SELECT rp.request_id, COUNT(*) AS hired
    FROM public.recruitment_pipeline rp
    WHERE lower(coalesce(rp.stage, '')) = 'hired'
    GROUP BY rp.request_id
  ) h ON h.request_id = hr.id
  WHERE hr.approval_status = 'approved'
    AND (
      is_superadmin()
      OR is_hr_user()
      OR is_director()
      OR (is_manager() AND hr.department = auth_department())
    );
$$;

COMMIT;
