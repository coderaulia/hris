-- Rollback: restore the original dashboard_open_hires_count() body

BEGIN;

CREATE OR REPLACE FUNCTION public.dashboard_open_hires_count()
RETURNS BIGINT
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  total BIGINT := 0;
BEGIN
  IF to_regclass('public.planned_hires') IS NULL THEN
    RETURN 0;
  END IF;

  EXECUTE $sql$
    SELECT count(*)
    FROM public.planned_hires
    WHERE lower(coalesce(status, '')) NOT IN ('filled', 'cancelled')
  $sql$ INTO total;

  RETURN COALESCE(total, 0);
END;
$$;

COMMIT;
