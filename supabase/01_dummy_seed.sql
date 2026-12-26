-- ==================================================
-- Demo seed data (fictional people, fictional numbers)
--
-- Run last, after complete-setup.sql and every active migration.
--
-- * All dates are relative to the day this file runs, so the demo always looks
--   current. Re-run it to refresh the dates.
-- * Re-running deletes and rebuilds the demo employees (EMP-xxxx with an
--   @demo.local email) and everything attached to them.
-- * It aborts without changes if the database holds any employee whose
--   auth_email is not @demo.local. Never run it against a real database.
-- * Supabase Auth users are not created here. See docs/fresh-supabase-setup.md.
-- ==================================================

BEGIN;

-- --------------------------------------------------
-- Safety guard
-- --------------------------------------------------
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.employees
    WHERE lower(coalesce(auth_email, '')) NOT LIKE '%@demo.local'
  ) THEN
    RAISE EXCEPTION 'Demo seed aborted: this database contains non-demo employees.';
  END IF;
END $$;

-- --------------------------------------------------
-- Session-only helpers
-- --------------------------------------------------
-- Stable UUID per logical key, so re-runs produce the same ids.
CREATE OR REPLACE FUNCTION pg_temp.demo_id(k TEXT) RETURNS UUID
LANGUAGE sql IMMUTABLE AS $$ SELECT md5('hris-demo:' || k)::uuid $$;

-- Stable pseudo-random value in [0, 1) per key.
CREATE OR REPLACE FUNCTION pg_temp.demo_noise(k TEXT) RETURNS NUMERIC
LANGUAGE sql IMMUTABLE AS $$
  SELECT ((('x' || substr(md5(k), 1, 7))::bit(28)::int) % 1000) / 1000.0
$$;

-- Period key (YYYY-MM) offset from the current month.
CREATE OR REPLACE FUNCTION pg_temp.demo_period(month_offset INT) RETURNS TEXT
LANGUAGE sql STABLE AS $$
  SELECT to_char(date_trunc('month', CURRENT_DATE) + make_interval(months => month_offset), 'YYYY-MM')
$$;

-- Same day, or the following Monday when the day is a weekend.
CREATE OR REPLACE FUNCTION pg_temp.demo_weekday(d DATE) RETURNS DATE
LANGUAGE sql IMMUTABLE AS $$
  SELECT d + CASE extract(isodow FROM d)::int WHEN 6 THEN 2 WHEN 7 THEN 1 ELSE 0 END
$$;

-- Monday-Friday days in an inclusive range (matches countWorkingDays in the app).
CREATE OR REPLACE FUNCTION pg_temp.demo_workdays(s DATE, e DATE) RETURNS INT
LANGUAGE sql STABLE AS $$
  SELECT greatest(1, count(*))::int
  FROM generate_series(s::timestamp, e::timestamp, interval '1 day') d
  WHERE extract(isodow FROM d) < 6
    AND NOT EXISTS (SELECT 1 FROM public.public_holidays h WHERE h.holiday_date = d::date)
$$;

-- --------------------------------------------------
-- Public holidays (before leave, so day counts skip them)
-- --------------------------------------------------
-- Fixed-date Indonesian national holidays, current and next year.
INSERT INTO public.public_holidays (holiday_date, name)
SELECT make_date(y.year, h.month, h.day), h.name
FROM (SELECT extract(year FROM CURRENT_DATE)::int + o AS year FROM (VALUES (0), (1)) v(o)) y
CROSS JOIN (VALUES
  (1, 1,  'Tahun Baru Masehi'),
  (5, 1,  'Hari Buruh Internasional'),
  (6, 1,  'Hari Lahir Pancasila'),
  (8, 17, 'Hari Kemerdekaan Republik Indonesia'),
  (12, 25, 'Hari Raya Natal')
) AS h(month, day, name)
ON CONFLICT (holiday_date) DO NOTHING;

-- --------------------------------------------------
-- Reset previous demo rows
-- --------------------------------------------------
CREATE TEMP TABLE demo_old ON COMMIT DROP AS
SELECT employee_id FROM public.employees
WHERE employee_id LIKE 'EMP-%' AND lower(auth_email) LIKE '%@demo.local';

DELETE FROM public.admin_activity_log
WHERE details ->> 'demo_seed' = 'true' OR actor_employee_id IN (SELECT employee_id FROM demo_old);
DELETE FROM public.document_signature_requests WHERE signer_employee_id IN (SELECT employee_id FROM demo_old);
DELETE FROM public.hr_document_archive WHERE employee_id IN (SELECT employee_id FROM demo_old);
DELETE FROM public.attendance_records WHERE employee_id IN (SELECT employee_id FROM demo_old);
DELETE FROM public.leave_requests WHERE employee_id IN (SELECT employee_id FROM demo_old);
DELETE FROM public.leave_balances WHERE employee_id IN (SELECT employee_id FROM demo_old);
DELETE FROM public.headcount_requests WHERE request_code LIKE 'HCR-DEMO-%';
DELETE FROM public.manpower_plans WHERE notes LIKE '[Demo]%';
-- Cascades to KPI, assessment, training, probation, PIP, and payroll rows.
DELETE FROM public.employees WHERE employee_id IN (SELECT employee_id FROM demo_old);

-- --------------------------------------------------
-- App settings and organisation structure
-- --------------------------------------------------
INSERT INTO public.app_settings (key, value) VALUES
  ('company_name', 'Nusantara Demo Company'),
  ('company_short', 'NDC'),
  ('kpi_hr_approval_required', 'true'),
  ('pip_threshold', '70'),
  ('probation_pass_threshold', '75'),
  ('levels', 'Junior, Intermediate, Senior, Lead, Manager, Director'),
  ('departments', 'IT, Sales, Marketing, Operations, HR, Finance'),
  ('dept_positions', '{
    "IT": ["Engineering Manager", "Frontend Engineer", "Backend Engineer", "QA Engineer", "DevOps Engineer", "System Administrator"],
    "Sales": ["Sales Manager", "Sales Executive", "Account Executive", "Partnership Associate"],
    "Marketing": ["Marketing Specialist", "Content Strategist"],
    "Operations": ["Operations Director", "Operations Analyst", "Operations Specialist"],
    "HR": ["HR Manager", "HR Generalist"],
    "Finance": ["Finance Analyst", "Accountant"]
  }')
ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value;

-- --------------------------------------------------
-- Employees (29). join_days = days before today.
-- perf = baseline KPI achievement used further below.
-- --------------------------------------------------
CREATE TEMP TABLE demo_emp (
  no INT PRIMARY KEY, name TEXT, position TEXT, seniority TEXT, department TEXT,
  manager_no INT, role TEXT, email TEXT, join_days INT, perf NUMERIC, birth_year INT, city TEXT
) ON COMMIT DROP;

INSERT INTO demo_emp VALUES
  ( 1, 'Andi Wijaya',       'System Administrator',  'Lead',         'IT',         NULL, 'superadmin', 'superadmin',    2100, 1.00, 1986, 'Jakarta'),
  ( 2, 'Ratna Kusuma',      'Operations Director',   'Director',     'Operations', NULL, 'director',   'director',      2600, 1.00, 1979, 'Surabaya'),
  ( 3, 'Dewi Lestari',      'HR Manager',            'Manager',      'HR',         2,    'hr',         'hr',            1900, 1.00, 1984, 'Bandung'),
  ( 4, 'Budi Santoso',      'Engineering Manager',   'Manager',      'IT',         2,    'manager',    'eng.manager',   1750, 0.97, 1985, 'Yogyakarta'),
  ( 5, 'Sinta Maharani',    'Sales Manager',         'Manager',      'Sales',      2,    'manager',    'sales.manager', 1600, 0.98, 1987, 'Medan'),
  ( 6, 'Raka Pratama',      'Frontend Engineer',     'Intermediate', 'IT',         4,    'employee',   'raka.frontend',  820, 0.95, 1996, 'Jakarta'),
  ( 7, 'Nia Permata',       'Backend Engineer',      'Senior',       'IT',         4,    'employee',   'nia.backend',   1240, 1.02, 1993, 'Semarang'),
  ( 8, 'Bima Saputra',      'Sales Executive',       'Intermediate', 'Sales',      5,    'employee',   'bima.sales',     700, 0.91, 1995, 'Bekasi'),
  ( 9, 'Tari Anggraini',    'Operations Analyst',    'Intermediate', 'Operations', 2,    'employee',   'tari.ops',       930, 0.96, 1994, 'Malang'),
  (10, 'Fajar Nugroho',     'QA Engineer',           'Intermediate', 'IT',         4,    'employee',   'fajar.qa',       640, 0.93, 1996, 'Solo'),
  (11, 'Galih Ramadhan',    'DevOps Engineer',       'Senior',       'IT',         4,    'employee',   'galih.devops',  1100, 1.01, 1991, 'Bogor'),
  (12, 'Intan Puspita',     'Frontend Engineer',     'Junior',       'IT',         4,    'employee',   'intan.frontend', 410, 0.86, 1999, 'Depok'),
  (13, 'Yoga Firmansyah',   'Backend Engineer',      'Intermediate', 'IT',         4,    'employee',   'yoga.backend',   760, 0.94, 1995, 'Bandung'),
  (14, 'Maya Safitri',      'Account Executive',     'Senior',       'Sales',      5,    'employee',   'maya.account',  1320, 1.05, 1992, 'Jakarta'),
  (15, 'Rizky Hidayat',     'Sales Executive',       'Senior',       'Sales',      5,    'employee',   'rizky.sales',   1050, 0.99, 1992, 'Palembang'),
  (16, 'Putri Amelia',      'Partnership Associate', 'Junior',       'Sales',      5,    'employee',   'putri.partner',  380, 0.89, 1999, 'Tangerang'),
  (17, 'Doni Kurniawan',    'Account Executive',     'Intermediate', 'Sales',      5,    'employee',   'doni.account',   690, 0.61, 1994, 'Makassar'),
  (18, 'Laras Wulandari',   'Marketing Specialist',  'Intermediate', 'Marketing',  2,    'employee',   'laras.marketing', 880, 0.97, 1995, 'Denpasar'),
  (19, 'Arif Setiawan',     'Content Strategist',    'Intermediate', 'Marketing',  2,    'employee',   'arif.content',   560, 0.92, 1996, 'Cirebon'),
  (20, 'Citra Handayani',   'Marketing Specialist',  'Senior',       'Marketing',  2,    'employee',   'citra.marketing', 1410, 1.03, 1990, 'Jakarta'),
  (21, 'Hendra Gunawan',    'Operations Specialist', 'Intermediate', 'Operations', 2,    'employee',   'hendra.ops',     980, 0.88, 1993, 'Sidoarjo'),
  (22, 'Wulan Cahyani',     'Operations Specialist', 'Junior',       'Operations', 2,    'employee',   'wulan.ops',      330, 0.90, 2000, 'Bekasi'),
  (23, 'Ahmad Fauzi',       'Operations Analyst',    'Senior',       'Operations', 2,    'employee',   'ahmad.ops',     1500, 1.00, 1989, 'Padang'),
  (24, 'Sari Rahmawati',    'HR Generalist',         'Intermediate', 'HR',         3,    'employee',   'sari.hr',        720, 0.98, 1995, 'Bandung'),
  (25, 'Eko Prasetyo',      'Finance Analyst',       'Intermediate', 'Finance',    2,    'employee',   'eko.finance',    860, 0.95, 1994, 'Semarang'),
  (26, 'Melati Kirana',     'Accountant',            'Senior',       'Finance',    2,    'employee',   'melati.finance', 1280, 1.02, 1991, 'Surabaya'),
  (27, 'Dimas Aditya',      'Frontend Engineer',     'Junior',       'IT',         4,    'employee',   'dimas.frontend',  75, 0.90, 2001, 'Jakarta'),
  (28, 'Vina Oktaviani',    'Sales Executive',       'Junior',       'Sales',      5,    'employee',   'vina.sales',      40, 0.85, 2001, 'Depok'),
  (29, 'Reza Mahendra',     'QA Engineer',           'Junior',       'IT',         4,    'employee',   'reza.qa',        150, 0.93, 1999, 'Bogor');

ALTER TABLE demo_emp ADD COLUMN id TEXT, ADD COLUMN manager_id TEXT, ADD COLUMN join_date DATE;
UPDATE demo_emp SET
  id = 'EMP-' || lpad(no::text, 4, '0'),
  manager_id = 'EMP-' || lpad(manager_no::text, 4, '0'),
  join_date = CURRENT_DATE - join_days;

INSERT INTO public.employees (
  employee_id, name, legal_name, position, seniority, job_level, department, manager_id, role,
  auth_email, join_date, place_of_birth, date_of_birth, address, nik_number, must_change_password
)
SELECT
  id, name, name, position, seniority, seniority, department, manager_id, role,
  email || '@demo.local', join_date, city,
  make_date(birth_year, 1 + (no * 5) % 12, 1 + (no * 7) % 28),
  'Jl. Contoh No. ' || no || ', ' || city,
  '0000000000' || lpad(no::text, 6, '0'),   -- deliberately not a valid NIK
  FALSE
FROM demo_emp;

-- --------------------------------------------------
-- Competencies (5 per position)
-- --------------------------------------------------
CREATE TEMP TABLE demo_comp (position TEXT, ord INT, name TEXT, rec TEXT, descr TEXT) ON COMMIT DROP;

INSERT INTO demo_comp
SELECT p.position, c.ord, c.name, c.rec, c.descr
FROM (SELECT DISTINCT position, department FROM demo_emp WHERE no > 3) p
JOIN (VALUES
  ('IT', 1, 'Technical Execution',    'Advanced engineering workshop',     'Delivers maintainable, tested work.'),
  ('IT', 2, 'Problem Solving',        'Debugging and root-cause clinic',   'Finds and fixes root causes.'),
  ('IT', 3, 'Quality and Security',   'Secure coding fundamentals',        'Applies quality and security standards.'),
  ('Sales', 1, 'Prospecting',         'Pipeline building workshop',        'Builds and qualifies a healthy pipeline.'),
  ('Sales', 2, 'Negotiation',         'Negotiation masterclass',           'Closes deals with healthy margins.'),
  ('Sales', 3, 'Account Management',  'Key account management course',     'Retains and grows existing accounts.'),
  ('Marketing', 1, 'Campaign Planning', 'Digital campaign planning course', 'Plans campaigns with measurable goals.'),
  ('Marketing', 2, 'Content Quality', 'Copywriting and storytelling class', 'Produces clear, on-brand content.'),
  ('Marketing', 3, 'Data Analysis',   'Marketing analytics course',        'Uses data to improve results.'),
  ('Operations', 1, 'Process Improvement', 'Lean operations workshop',     'Finds and removes process waste.'),
  ('Operations', 2, 'Data Analysis',  'Excel and reporting course',        'Turns operational data into decisions.'),
  ('Operations', 3, 'Vendor Coordination', 'Vendor management course',     'Keeps vendors on time and on budget.'),
  ('HR', 1, 'Employee Relations',     'Industrial relations course',       'Handles employee matters fairly.'),
  ('HR', 2, 'Recruitment',            'Structured interviewing workshop',  'Hires well with a consistent process.'),
  ('HR', 3, 'Labour Compliance',      'Indonesian labour law refresher',   'Applies current labour regulation.'),
  ('Finance', 1, 'Financial Reporting', 'Financial reporting course',      'Prepares accurate, timely reports.'),
  ('Finance', 2, 'Tax Compliance',    'Indonesian tax brevet course',      'Applies tax rules correctly.'),
  ('Finance', 3, 'Accuracy',          'Internal control workshop',         'Keeps error rates low.')
) AS c(department, ord, name, rec, descr) ON c.department = p.department
UNION ALL
SELECT p.position, c.ord, c.name, c.rec, c.descr
FROM (SELECT DISTINCT position FROM demo_emp WHERE no > 3) p
CROSS JOIN (VALUES
  (4, 'Communication', 'Effective communication workshop', 'Communicates clearly with the team.'),
  (5, 'Ownership',     'Personal effectiveness training',  'Takes responsibility for outcomes.')
) AS c(ord, name, rec, descr);

INSERT INTO public.competency_config (position_name, competencies)
SELECT position, jsonb_agg(jsonb_build_object('name', name, 'rec', rec, 'desc', descr) ORDER BY ord)
FROM demo_comp GROUP BY position
ON CONFLICT (position_name) DO UPDATE SET competencies = EXCLUDED.competencies;

-- --------------------------------------------------
-- KPI definitions (2 per position; category = position)
-- The app scores value / target, so every metric is higher-is-better.
-- --------------------------------------------------
CREATE TEMP TABLE demo_kpi (position TEXT, ord INT, name TEXT, target NUMERIC, unit TEXT, weight NUMERIC, id UUID) ON COMMIT DROP;

INSERT INTO demo_kpi (position, ord, name, target, unit, weight) VALUES
  ('Engineering Manager',   1, 'Sprint Goals Achieved',         90,        '%',         60),
  ('Engineering Manager',   2, 'Team Reviews Completed',        8,         'Reviews',   40),
  ('Frontend Engineer',     1, 'Story Points Delivered',        40,        'Points',    60),
  ('Frontend Engineer',     2, 'UI Test Coverage',              80,        '%',         40),
  ('Backend Engineer',      1, 'API Features Delivered',        12,        'Features',  60),
  ('Backend Engineer',      2, 'Service Uptime',                99,        '%',         40),
  ('QA Engineer',           1, 'Test Cases Executed',           200,       'Cases',     60),
  ('QA Engineer',           2, 'Automation Coverage',           70,        '%',         40),
  ('DevOps Engineer',       1, 'Successful Deployments',        30,        'Deploys',   50),
  ('DevOps Engineer',       2, 'Infrastructure Uptime',         99,        '%',         50),
  ('Sales Manager',         1, 'Team Revenue',                  900000000, 'IDR',       70),
  ('Sales Manager',         2, 'Coaching Sessions',             10,        'Sessions',  30),
  ('Sales Executive',       1, 'Monthly Sales Revenue',         200000000, 'IDR',       70),
  ('Sales Executive',       2, 'Client Meetings',               25,        'Meetings',  30),
  ('Account Executive',     1, 'Renewal Revenue',               180000000, 'IDR',       60),
  ('Account Executive',     2, 'Account Health Reviews',        15,        'Reviews',   40),
  ('Partnership Associate', 1, 'New Partners Signed',           4,         'Partners',  60),
  ('Partnership Associate', 2, 'Partner Leads Generated',       30,        'Leads',     40),
  ('Marketing Specialist',  1, 'Qualified Leads',               150,       'Leads',     60),
  ('Marketing Specialist',  2, 'Campaigns Launched',            5,         'Campaigns', 40),
  ('Content Strategist',    1, 'Content Pieces Published',      20,        'Pieces',    50),
  ('Content Strategist',    2, 'Organic Sessions',              25000,     'Sessions',  50),
  ('Operations Analyst',    1, 'Reports Delivered On Time',     95,        '%',         50),
  ('Operations Analyst',    2, 'Process Improvements',          4,         'Projects',  50),
  ('Operations Specialist', 1, 'Orders Processed',              500,       'Orders',    60),
  ('Operations Specialist', 2, 'On-Time Fulfilment',            95,        '%',         40),
  ('HR Generalist',         1, 'Vacancies Filled',              3,         'Hires',     50),
  ('HR Generalist',         2, 'Employee Requests Resolved',    95,        '%',         50),
  ('Finance Analyst',       1, 'Budget Reviews Completed',      6,         'Reviews',   50),
  ('Finance Analyst',       2, 'Forecast Accuracy',             90,        '%',         50),
  ('Accountant',            1, 'Reconciliations Completed',     40,        'Accounts',  60),
  ('Accountant',            2, 'On-Time Month Close',           95,        '%',         40);
UPDATE demo_kpi SET id = pg_temp.demo_id('kpi:' || position || ':' || ord);

INSERT INTO public.kpi_definitions (
  id, name, description, category, target, unit, effective_period, approval_status,
  approval_required, is_active, latest_version_no, approved_by, approved_at
)
SELECT id, name, name || ' per month for ' || position || '.', position, target, unit,
       pg_temp.demo_period(-6), 'approved', TRUE, TRUE, 1, 'EMP-0003', now() - interval '190 days'
FROM demo_kpi
ON CONFLICT (id) DO UPDATE SET
  name = EXCLUDED.name, description = EXCLUDED.description, category = EXCLUDED.category,
  target = EXCLUDED.target, unit = EXCLUDED.unit, effective_period = EXCLUDED.effective_period,
  approval_status = 'approved', is_active = TRUE, latest_version_no = 1,
  approved_by = EXCLUDED.approved_by, approved_at = EXCLUDED.approved_at;

DELETE FROM public.kpi_definition_versions WHERE kpi_definition_id IN (SELECT id FROM demo_kpi);
INSERT INTO public.kpi_definition_versions (
  id, kpi_definition_id, version_no, effective_period, name, description, category, target, unit,
  status, request_note, requested_by, requested_at, approved_by, approved_at
)
SELECT pg_temp.demo_id('kpiver1:' || id), id, 1, pg_temp.demo_period(-6), name,
       name || ' per month for ' || position || '.', position, target, unit,
       'approved', 'Initial KPI definition', 'EMP-0003', now() - interval '192 days',
       'EMP-0003', now() - interval '190 days'
FROM demo_kpi;

-- One definition change waiting for HR approval.
INSERT INTO public.kpi_definition_versions (
  id, kpi_definition_id, version_no, effective_period, name, description, category, target, unit,
  status, request_note, requested_by, requested_at
)
SELECT pg_temp.demo_id('kpiver2:' || id), id, 2, pg_temp.demo_period(1), name,
       name || ' per month for ' || position || '.', position, 85, unit,
       'pending', 'Raise the coverage bar for the next release cycle.', 'EMP-0004', now() - interval '2 days'
FROM demo_kpi WHERE position = 'Frontend Engineer' AND ord = 2;

DELETE FROM public.kpi_weight_profiles WHERE profile_name LIKE 'Demo - %';
INSERT INTO public.kpi_weight_profiles (id, profile_name, department, position, active)
SELECT DISTINCT pg_temp.demo_id('weight:' || k.position), 'Demo - ' || k.position, e.department, k.position, TRUE
FROM demo_kpi k JOIN demo_emp e ON e.position = k.position;
INSERT INTO public.kpi_weight_items (profile_id, kpi_id, weight_pct)
SELECT pg_temp.demo_id('weight:' || position), id, weight FROM demo_kpi;

-- --------------------------------------------------
-- KPI targets, records, and weighted scores
-- Six past months plus the current month (the dashboard default).
-- --------------------------------------------------
INSERT INTO public.employee_kpi_target_versions (
  id, employee_id, kpi_id, effective_period, version_no, target_value, unit, status,
  request_note, requested_by, requested_at, approved_by, approved_at
)
SELECT pg_temp.demo_id('target:' || e.id || ':' || k.id), e.id, k.id,
       greatest(pg_temp.demo_period(-6), to_char(e.join_date, 'YYYY-MM')), 1,
       k.target, k.unit, 'approved', 'Baseline target', e.manager_id,
       greatest(now() - interval '188 days', e.join_date::timestamptz), 'EMP-0003',
       greatest(now() - interval '187 days', e.join_date::timestamptz)
FROM demo_emp e JOIN demo_kpi k ON k.position = e.position;

-- Target changes waiting for HR approval.
INSERT INTO public.employee_kpi_target_versions (
  id, employee_id, kpi_id, effective_period, version_no, target_value, unit, status,
  request_note, requested_by, requested_at
)
SELECT pg_temp.demo_id('target-pending:' || e.id || ':' || k.id), e.id, k.id, pg_temp.demo_period(1), 2,
       round(k.target * 1.1), k.unit, 'pending', 'Stretch target after a strong half.', e.manager_id,
       now() - make_interval(days => e.no % 4 + 1)
FROM demo_emp e JOIN demo_kpi k ON k.position = e.position AND k.ord = 1
WHERE e.no IN (7, 14, 15);

CREATE TEMP TABLE demo_rec ON COMMIT DROP AS
SELECT e.id AS employee_id, e.manager_id, k.id AS kpi_id, k.ord, k.name, k.unit, k.position, k.weight, k.target,
       p.off, pg_temp.demo_period(p.off) AS period,
       CASE
         WHEN k.unit = '%'      THEN least(100, round(k.target * m.mult, 1))
         WHEN k.unit = 'IDR'    THEN round(k.target * m.mult, -5)
         WHEN k.target >= 20    THEN round(k.target * m.mult)
         ELSE greatest(1, round(k.target * m.mult))
       END AS value
FROM demo_emp e
JOIN demo_kpi k ON k.position = e.position
CROSS JOIN generate_series(-6, 0) AS p(off)
CROSS JOIN LATERAL (
  SELECT e.perf + 0.008 * (p.off + 3) + (pg_temp.demo_noise(e.id || k.id || p.off) - 0.5) * 0.12 AS mult
) m
WHERE pg_temp.demo_period(p.off) >= to_char(e.join_date, 'YYYY-MM');

INSERT INTO public.kpi_records (
  id, employee_id, kpi_id, period, value, notes, submitted_by, submitted_at, updated_by,
  target_snapshot, kpi_name_snapshot, kpi_unit_snapshot, kpi_category_snapshot,
  definition_version_id, target_version_id
)
SELECT pg_temp.demo_id('rec:' || employee_id || ':' || kpi_id || ':' || off), employee_id, kpi_id, period, value,
       CASE WHEN off = 0 THEN 'Month to date' ELSE '' END, manager_id,
       least(now(), date_trunc('month', CURRENT_DATE) + make_interval(months => off + 1) - interval '2 days'),
       manager_id, target, name, unit, position,
       pg_temp.demo_id('kpiver1:' || kpi_id), pg_temp.demo_id('target:' || employee_id || ':' || kpi_id)
FROM demo_rec;

INSERT INTO public.employee_performance_scores (employee_id, period, score_type, total_score, detail, calculated_by, calculated_at)
SELECT r.employee_id, r.period, 'kpi_weighted',
       round(sum(r.value / r.target * 100 * r.weight / 100), 2),
       jsonb_build_object(
         'weighted', TRUE, 'metric_count', count(*),
         'profile_id', pg_temp.demo_id('weight:' || r.position), 'profile_name', 'Demo - ' || r.position,
         'items', jsonb_agg(jsonb_build_object(
           'kpi_id', r.kpi_id, 'period', r.period, 'value', r.value, 'target', r.target,
           'achievement_pct', r.value / r.target * 100, 'weight_pct', r.weight,
           'normalized_weight_pct', r.weight,
           'contribution', round(r.value / r.target * r.weight, 2)) ORDER BY r.ord)),
       r.manager_id,
       least(now(), date_trunc('month', CURRENT_DATE) + make_interval(months => r.off + 1) - interval '1 day')
FROM demo_rec r
GROUP BY r.employee_id, r.period, r.position, r.manager_id, r.off;

-- --------------------------------------------------
-- Assessments. EMP-0012, 0019, 0022, 0025, 0028 are left without a manager
-- assessment so coverage reports show a realistic gap.
-- --------------------------------------------------
CREATE TEMP TABLE demo_score ON COMMIT DROP AS
SELECT e.id AS employee_id, e.manager_id, e.position, e.seniority, t.kind, c.name,
       greatest(3, least(10, round(
         e.perf * 8 + CASE t.kind WHEN 'self' THEN 0.4 ELSE 0 END
         + (pg_temp.demo_noise(e.id || t.kind || c.name) - 0.5) * 3)))::numeric AS score,
       now() - make_interval(days => 5 + (e.no * 7) % 70 + CASE t.kind WHEN 'self' THEN 3 ELSE 0 END) AS assessed_at
FROM demo_emp e
CROSS JOIN (VALUES ('manager'), ('self')) AS t(kind)
JOIN demo_comp c ON c.position = e.position
WHERE e.role = 'employee'
  AND ((t.kind = 'manager' AND e.no NOT IN (12, 19, 22, 25, 28))
    OR (t.kind = 'self' AND e.no % 2 = 0 AND e.no <> 28));

INSERT INTO public.employee_assessments (
  id, employee_id, assessment_type, percentage, seniority, assessed_at, assessed_by, source_date
)
SELECT pg_temp.demo_id('assess:' || employee_id || ':' || kind), employee_id, kind, round(avg(score) * 10),
       seniority, assessed_at, CASE kind WHEN 'self' THEN employee_id ELSE manager_id END,
       to_char(assessed_at, 'YYYY-MM-DD')
FROM demo_score GROUP BY employee_id, kind, seniority, assessed_at, manager_id;

INSERT INTO public.employee_assessment_scores (assessment_id, competency_name, score, note)
SELECT pg_temp.demo_id('assess:' || employee_id || ':' || kind), name, score,
       CASE WHEN score < 7 THEN 'Needs a development plan.' WHEN score >= 9 THEN 'Clear strength.' ELSE '' END
FROM demo_score;

-- Previous manager assessment, about six months earlier.
INSERT INTO public.employee_assessment_history (employee_id, assessment_type, assessed_on, percentage, seniority, position, created_at)
SELECT a.employee_id, 'manager', to_char(a.assessed_at - interval '180 days', 'YYYY-MM-DD'),
       greatest(40, a.percentage - 3 - (e.no % 6)), a.seniority, e.position, a.assessed_at - interval '180 days'
FROM public.employee_assessments a JOIN demo_emp e ON e.id = a.employee_id
WHERE a.assessment_type = 'manager' AND e.join_days > 330;

-- --------------------------------------------------
-- Training records
-- --------------------------------------------------
INSERT INTO public.employee_training_records (employee_id, course, start_date, end_date, provider, status, notes)
SELECT 'EMP-' || lpad(t.no::text, 4, '0'), t.course,
       to_char(CURRENT_DATE + t.start_off, 'YYYY-MM-DD'), to_char(CURRENT_DATE + t.start_off + t.len, 'YYYY-MM-DD'),
       t.provider, t.status, t.notes
FROM (VALUES
  ( 6, 'Advanced engineering workshop',     -95, 2,  'Internal Academy',  'completed', 'Applied to the design system.'),
  ( 6, 'Secure coding fundamentals',         14, 1,  'Internal Academy',  'planned',   ''),
  ( 7, 'Cloud architecture certification',  -60, 45, 'Online Course',     'completed', 'Passed the final exam.'),
  ( 8, 'Negotiation masterclass',           -12, 30, 'Sales Institute',   'ongoing',   ''),
  ( 9, 'Lean operations workshop',          -80, 2,  'Operations Forum',  'completed', ''),
  (10, 'Test automation bootcamp',          -20, 40, 'Online Course',     'ongoing',   ''),
  (11, 'Kubernetes administration',         -130, 30, 'Online Course',    'completed', ''),
  (12, 'Secure coding fundamentals',         14, 1,  'Internal Academy',  'planned',   ''),
  (14, 'Key account management course',     -70, 3,  'Sales Institute',   'completed', ''),
  (17, 'Pipeline building workshop',         -8, 21, 'Sales Institute',   'ongoing',   'Part of the improvement plan.'),
  (18, 'Marketing analytics course',        -35, 28, 'Online Course',     'completed', ''),
  (20, 'Leadership essentials',              21, 2,  'Internal Academy',  'approved',  ''),
  (21, 'Vendor management course',         -110, 2,  'Operations Forum',  'completed', ''),
  (24, 'Indonesian labour law refresher',   -25, 1,  'HR Community',      'completed', ''),
  (26, 'Indonesian tax brevet course',      -45, 90, 'Tax Institute',     'ongoing',   ''),
  (27, 'New hire onboarding',               -74, 4,  'Internal Academy',  'completed', ''),
  (28, 'New hire onboarding',               -39, 4,  'Internal Academy',  'completed', '')
) AS t(no, course, start_off, len, provider, status, notes);

-- --------------------------------------------------
-- Probation: EMP-0027 ends within 30 days, EMP-0028 is early, EMP-0029 passed.
-- Work score follows the app: day-weighted KPI score x 50%.
-- --------------------------------------------------
CREATE TEMP TABLE demo_prob ON COMMIT DROP AS
SELECT e.id AS employee_id, e.no, e.manager_id, e.join_date, w.month_no,
       (e.join_date + make_interval(months => w.month_no - 1))::date AS period_start,
       (e.join_date + make_interval(months => w.month_no))::date - 1 AS period_end,
       CASE w.month_no WHEN 1 THEN 22 WHEN 2 THEN 24 ELSE 25 END::numeric AS managing,
       CASE w.month_no WHEN 1 THEN 1 ELSE 0 END::numeric AS deduction
FROM demo_emp e CROSS JOIN generate_series(1, 3) AS w(month_no)
WHERE e.no IN (27, 28, 29);
DELETE FROM demo_prob WHERE period_end >= CURRENT_DATE;  -- only finished months are scored
ALTER TABLE demo_prob ADD COLUMN work NUMERIC;
UPDATE demo_prob p SET work = least(50, round(0.5 * (
  SELECT sum(s.total_score * o.days) / nullif(sum(o.days), 0)
  FROM public.employee_performance_scores s
  CROSS JOIN LATERAL (
    SELECT greatest(0,
      least(p.period_end, (to_date(s.period, 'YYYY-MM') + interval '1 month')::date - 1)
      - greatest(p.period_start, to_date(s.period, 'YYYY-MM')) + 1) AS days
  ) o
  WHERE s.employee_id = p.employee_id), 2));

INSERT INTO public.probation_reviews (
  id, employee_id, review_period_start, review_period_end, quantitative_score, qualitative_score,
  final_score, decision, manager_notes, reviewed_by, reviewed_at
)
SELECT pg_temp.demo_id('prob:' || e.id), e.id, e.join_date, (e.join_date + interval '3 months')::date - 1,
       round(avg(p.work), 2), round(avg(p.managing + 20 - p.deduction), 2),
       round(avg(p.work + p.managing + 20 - p.deduction), 2),
       CASE e.no WHEN 29 THEN 'pass' ELSE 'pending' END,
       CASE e.no WHEN 29 THEN 'Consistent delivery. Confirmed as a permanent employee.'
                 ELSE 'On track. Final decision at the end of the probation period.' END,
       e.manager_id,
       CASE e.no WHEN 29 THEN e.join_date + interval '3 months' ELSE now() - interval '3 days' END
FROM demo_emp e JOIN demo_prob p ON p.employee_id = e.id
GROUP BY e.id, e.no, e.join_date, e.manager_id;

INSERT INTO public.probation_monthly_scores (
  probation_review_id, month_no, period_start, period_end, work_performance_score, managing_task_score,
  manager_qualitative_text, manager_note, attendance_deduction, attitude_score, monthly_total
)
SELECT pg_temp.demo_id('prob:' || employee_id), month_no, period_start, period_end, work, managing,
       CASE month_no WHEN 1 THEN 'Learning the workflow quickly.' WHEN 2 THEN 'Works independently on most tasks.'
                     ELSE 'Meets the expectations of the role.' END,
       '', deduction, 20 - deduction, work + managing + 20 - deduction
FROM demo_prob;

INSERT INTO public.probation_attendance_records (
  probation_review_id, month_no, event_date, event_type, qty, deduction_points, note, entered_by
)
SELECT pg_temp.demo_id('prob:' || employee_id), 1, pg_temp.demo_weekday(period_start + 20), 'late_in', 4, 1,
       'Late clock-in 4 times this month.', 'EMP-0003'
FROM demo_prob WHERE month_no = 1;

-- --------------------------------------------------
-- PIP: one active (EMP-0017), one completed (EMP-0021)
-- --------------------------------------------------
INSERT INTO public.pip_plans (
  id, employee_id, trigger_reason, trigger_period, start_date, target_end_date, status, owner_manager_id, summary, closed_at
)
SELECT pg_temp.demo_id('pip:17'), 'EMP-0017',
       'KPI score ' || round(s.total_score, 1) || ' below threshold 70', s.period,
       CURRENT_DATE - 25, CURRENT_DATE + 35, 'active', 'EMP-0005',
       'Rebuild renewal pipeline and restore account review cadence.', NULL::timestamptz
FROM public.employee_performance_scores s
WHERE s.employee_id = 'EMP-0017' AND s.period = pg_temp.demo_period(-1)
UNION ALL
SELECT pg_temp.demo_id('pip:21'), 'EMP-0021', 'Order accuracy issues raised by operations', pg_temp.demo_period(-7),
       CURRENT_DATE - 200, CURRENT_DATE - 140, 'completed', 'EMP-0002',
       'Order accuracy recovered and held for two months.', now() - interval '140 days';

INSERT INTO public.pip_actions (pip_plan_id, action_title, action_detail, due_date, progress_pct, status, checkpoint_note)
VALUES
  (pg_temp.demo_id('pip:17'), 'Weekly pipeline review with manager', 'Review every open renewal each Monday.', CURRENT_DATE + 30, 50, 'in_progress', 'Four sessions held so far.'),
  (pg_temp.demo_id('pip:17'), 'Complete pipeline building workshop', 'Finish the course and share notes.', CURRENT_DATE + 13, 40, 'in_progress', ''),
  (pg_temp.demo_id('pip:17'), 'Reach 80% of renewal target', 'Measured on monthly renewal revenue.', CURRENT_DATE + 35, 0, 'todo', ''),
  (pg_temp.demo_id('pip:17'), 'Agree on improvement goals', 'Kick-off meeting with HR and manager.', CURRENT_DATE - 22, 100, 'done', 'Goals signed off.'),
  (pg_temp.demo_id('pip:21'), 'Double-check high-value orders', 'Second check before dispatch.', CURRENT_DATE - 160, 100, 'done', 'No errors in the final month.');

-- --------------------------------------------------
-- Manpower plans, headcount requests, recruitment pipeline
-- --------------------------------------------------
INSERT INTO public.manpower_plans (
  id, period, department, position, seniority, planned_headcount, approved_headcount, status, notes, created_by, updated_by
)
SELECT pg_temp.demo_id('plan:' || p.no), pg_temp.demo_period(p.off), p.department, p.position, p.seniority,
       p.planned, p.approved, p.status, '[Demo] ' || p.notes, 'EMP-0003', 'EMP-0003'
FROM (VALUES
  (1, 0, 'IT',         'Backend Engineer',      'Intermediate', 3, 3, 'active',    'Payment integration capacity.'),
  (2, 0, 'IT',         'QA Engineer',           'Intermediate', 2, 2, 'active',    'Automation coverage.'),
  (3, 0, 'Sales',      'Sales Executive',       'Intermediate', 3, 2, 'approved',  'West Java expansion.'),
  (4, 1, 'Marketing',  'Content Strategist',    'Intermediate', 2, 0, 'submitted', 'Content programme growth.'),
  (5, 1, 'Operations', 'Operations Specialist', 'Junior',       3, 3, 'approved',  'Second fulfilment shift.'),
  (6, 1, 'Finance',    'Accountant',            'Senior',       2, 0, 'draft',     'Pending budget review.')
) AS p(no, off, department, position, seniority, planned, approved, status, notes);

INSERT INTO public.headcount_requests (
  id, plan_id, request_code, department, position, seniority, requested_count, business_reason, priority,
  requested_by, approved_by, approval_status, approval_note, target_hire_date, created_at
)
SELECT pg_temp.demo_id('hcr:' || r.no), pg_temp.demo_id('plan:' || r.no), 'HCR-DEMO-' || lpad(r.no::text, 3, '0'),
       p.department, p.position, p.seniority, r.cnt, r.reason, r.priority, r.requested_by,
       CASE WHEN r.status = 'pending' THEN NULL ELSE 'EMP-0003' END, r.status, r.note,
       CURRENT_DATE + r.hire_off, now() - make_interval(days => r.age)
FROM (VALUES
  (1, 2, 'Two engineers needed for the payment integration.', 'high',   'EMP-0004', 'approved', 'Approved within budget.',            30, 45),
  (2, 1, 'Regression cycles are delaying releases.',          'normal', 'EMP-0004', 'approved', 'Approved.',                          20, 38),
  (3, 1, 'New territory opening in West Java.',               'urgent', 'EMP-0005', 'approved', 'Approved. Prioritise local hires.',  14, 30),
  (4, 1, 'Content demand has doubled since last quarter.',    'normal', 'EMP-0002', 'pending',  '',                                   50, 4),
  (5, 2, 'Second fulfilment shift starts next month.',        'high',   'EMP-0002', 'pending',  '',                                   40, 2),
  (6, 1, 'Extra month-end close capacity.',                   'low',    'EMP-0002', 'rejected', 'Revisit after the budget review.',   60, 12)
) AS r(no, cnt, reason, priority, requested_by, status, note, hire_off, age)
JOIN public.manpower_plans p ON p.id = pg_temp.demo_id('plan:' || r.no);

INSERT INTO public.recruitment_pipeline (
  request_id, candidate_name, stage, source, owner_id, stage_updated_at, offer_status, expected_start_date, notes
)
SELECT pg_temp.demo_id('hcr:' || c.req), c.name, c.stage, c.source, c.owner, now() - make_interval(days => c.age),
       c.offer, CASE WHEN c.start_off IS NULL THEN NULL ELSE pg_temp.demo_weekday(CURRENT_DATE + c.start_off) END, c.notes
FROM (VALUES
  (1, 'Bagus Permadi',    'offer',     'LinkedIn',  'EMP-0004', 3,  'Sent',     21,        'Waiting for the signed offer.'),
  (1, 'Kartika Sari',     'interview', 'Referral',  'EMP-0004', 5,  '',         NULL::int, 'Technical interview passed.'),
  (1, 'Ilham Maulana',    'screening', 'Job Board', 'EMP-0004', 2,  '',         NULL,      ''),
  (1, 'Nadia Putri',      'sourcing',  'LinkedIn',  'EMP-0004', 1,  '',         NULL,      ''),
  (2, 'Teguh Wicaksono',  'interview', 'Agency',    'EMP-0004', 8,  '',         NULL,      'Second round to be scheduled.'),
  (2, 'Ayu Lestari',      'screening', 'Job Board', 'EMP-0004', 4,  '',         NULL,      ''),
  (2, 'Rangga Putra',     'closed',    'LinkedIn',  'EMP-0004', 15, 'Declined', NULL,      'Accepted another offer.'),
  (3, 'Siska Damayanti',  'hired',     'Referral',  'EMP-0005', 6,  'Accepted', 10,        'Starts with the new territory team.'),
  (3, 'Joko Susilo',      'closed',    'Job Board', 'EMP-0005', 9,  '',         NULL,      'Position filled.')
) AS c(req, name, stage, source, owner, age, offer, start_off, notes);

-- --------------------------------------------------
-- Leave: approved, pending, and rejected requests plus matching balances
-- --------------------------------------------------
CREATE TEMP TABLE demo_leave ON COMMIT DROP AS
SELECT l.no, 'EMP-' || lpad(l.emp::text, 4, '0') AS employee_id, l.code,
       pg_temp.demo_weekday(CURRENT_DATE + l.off) AS start_date,
       pg_temp.demo_weekday(pg_temp.demo_weekday(CURRENT_DATE + l.off) + l.len - 1) AS end_date,
       l.status, l.reason, l.note
FROM (VALUES
  ( 1,  6, 'cuti_tahunan', -48, 3, 'approved', 'Family trip',                 ''),
  ( 2,  7, 'cuti_tahunan', -30, 2, 'approved', 'Personal leave',              ''),
  ( 3,  8, 'sakit',        -10, 1, 'approved', 'Fever',                       'Get well soon.'),
  ( 4,  9, 'cuti_tahunan',  -8, 2, 'approved', 'Family event',                ''),
  ( 5, 14, 'cuti_spesial', -65, 3, 'approved', 'Wedding',                     'Congratulations!'),
  ( 6, 18, 'izin',          -5, 1, 'approved', 'Government office errand',    ''),
  ( 7, 23, 'cuti_tahunan', -20, 4, 'approved', 'Trip to hometown',            ''),
  ( 8, 13, 'cuti_tahunan', -15, 5, 'rejected', 'Vacation',                    'Overlaps with the release week.'),
  ( 9,  6, 'cuti_tahunan',   9, 2, 'pending',  'Family visit',                ''),
  (10, 10, 'cuti_tahunan',  12, 3, 'pending',  'Vacation',                    ''),
  (11, 15, 'izin',           4, 1, 'pending',  'School registration',         ''),
  (12, 20, 'cuti_tahunan',  18, 5, 'pending',  'Overseas trip',               ''),
  (13, 24, 'cuti_tahunan',   7, 1, 'pending',  'Personal matters',            '')
) AS l(no, emp, code, off, len, status, reason, note);

INSERT INTO public.leave_requests (
  id, employee_id, leave_type_id, start_date, end_date, days_count, reason, status,
  approver_id, decided_at, decision_note, created_by, created_at
)
SELECT pg_temp.demo_id('leave:' || l.no), l.employee_id, t.id, l.start_date, l.end_date,
       pg_temp.demo_workdays(l.start_date, l.end_date), l.reason, l.status,
       CASE WHEN l.status = 'pending' THEN NULL ELSE e.manager_id END,
       CASE WHEN l.status = 'pending' THEN NULL ELSE least(now(), l.start_date - interval '4 days') END,
       nullif(l.note, ''), l.employee_id,
       least(now() - interval '1 day', l.start_date - interval '7 days')
FROM demo_leave l
JOIN public.leave_types t ON t.code = l.code
JOIN demo_emp e ON e.id = l.employee_id;

-- Annual balances for each year the demo touches, then usage from approved requests.
INSERT INTO public.leave_balances (employee_id, leave_type_id, year, entitled_days, used_days, carried_over_days)
SELECT e.id, t.id, y.year, t.default_quota_days, 0,
       CASE WHEN e.join_days > 730 THEN e.no % 4 ELSE 0 END
FROM demo_emp e
JOIN public.leave_types t ON t.code = 'cuti_tahunan'
CROSS JOIN (
  SELECT DISTINCT extract(year FROM CURRENT_DATE + o)::int AS year FROM (VALUES (-65), (0), (31)) AS v(o)
) y;

INSERT INTO public.leave_balances AS b (employee_id, leave_type_id, year, entitled_days, used_days)
SELECT r.employee_id, r.leave_type_id, extract(year FROM r.start_date)::int,
       coalesce(max(t.default_quota_days), 0), sum(r.days_count)
FROM public.leave_requests r
JOIN public.leave_types t ON t.id = r.leave_type_id
JOIN demo_emp e ON e.id = r.employee_id
WHERE r.status = 'approved'
GROUP BY 1, 2, 3
ON CONFLICT (employee_id, leave_type_id, year) DO UPDATE SET used_days = EXCLUDED.used_days;

-- --------------------------------------------------
-- Attendance: last 21 days, working days only, up to yesterday.
-- within_geofence is computed by the database trigger. No selfie photos.
-- --------------------------------------------------
INSERT INTO public.attendance_work_sites (id, name, latitude, longitude, radius_m, active, created_by)
VALUES
  (pg_temp.demo_id('site:jkt'), 'Demo Office Jakarta', -6.2088, 106.8456, 150, TRUE, 'EMP-0003'),
  (pg_temp.demo_id('site:bdg'), 'Demo Office Bandung', -6.9175, 107.6191, 150, TRUE, 'EMP-0003')
ON CONFLICT (id) DO UPDATE SET active = TRUE;

CREATE TEMP TABLE demo_day ON COMMIT DROP AS
SELECT e.id AS employee_id, d::date AS work_date,
       pg_temp.demo_noise('in' || e.id || d::date) AS n_in,
       pg_temp.demo_noise('out' || e.id || d::date) AS n_out,
       pg_temp.demo_noise('geo' || e.id || d::date) AS n_geo,
       CASE WHEN e.no % 6 = 0 THEN -6.9175 ELSE -6.2088 END AS lat,
       CASE WHEN e.no % 6 = 0 THEN 107.6191 ELSE 106.8456 END AS lon
FROM demo_emp e
CROSS JOIN generate_series((CURRENT_DATE - 21)::timestamp, (CURRENT_DATE - 1)::timestamp, interval '1 day') d
WHERE e.no > 2
  AND extract(isodow FROM d) < 6
  AND d::date >= e.join_date
  AND pg_temp.demo_noise('absent' || e.id || d::date) >= 0.03
  AND NOT EXISTS (
    SELECT 1 FROM demo_leave l
    WHERE l.employee_id = e.id AND l.status = 'approved' AND d::date BETWEEN l.start_date AND l.end_date
  );

INSERT INTO public.attendance_records (
  employee_id, event_type, event_time, latitude, longitude, accuracy_m, address, device_info, note, created_at
)
SELECT p.employee_id, p.event_type, p.event_time, p.lat, p.lon, p.accuracy, p.address,
       '{"platform": "demo"}'::jsonb, p.note, p.event_time
FROM (
  -- Clock in between 07:45 and 08:20 WIB, with some late arrivals.
  SELECT employee_id, 'clock_in' AS event_type,
         (work_date + time '07:45' + make_interval(mins => (n_in * 35)::int + CASE WHEN n_in > 0.88 THEN 40 ELSE 0 END))
           AT TIME ZONE 'Asia/Jakarta' AS event_time,
         lat + CASE WHEN n_geo > 0.93 THEN 0.03 ELSE (n_geo - 0.5) * 0.001 END AS lat, lon,
         round(5 + n_geo * 20) AS accuracy,
         CASE WHEN n_geo > 0.93 THEN 'Client site' ELSE 'Office' END AS address,
         CASE WHEN n_geo > 0.93 THEN 'Client visit' END AS note
  FROM demo_day
  UNION ALL
  -- Clock out between 17:00 and 18:15 WIB; about 4% are forgotten.
  SELECT employee_id, 'clock_out',
         (work_date + time '17:00' + make_interval(mins => (n_out * 75)::int)) AT TIME ZONE 'Asia/Jakarta',
         lat + (n_out - 0.5) * 0.001, lon, round(5 + n_out * 20), 'Office', NULL
  FROM demo_day WHERE n_out < 0.96
) p;

-- --------------------------------------------------
-- Payroll rows for payslips: last 3 closed months. Illustrative amounts,
-- not a tax or BPJS calculation.
-- --------------------------------------------------
INSERT INTO public.hr_payroll_records (
  employee_id, payroll_period, payroll_cutoff_start, payroll_cutoff_end, grade_level, ptkp, npwp, nik_number,
  job_position, organization, basic_salary, overtime, commission, bonus, pph21, bpjs_kes, bpjs_tk,
  other_deduction, bpjs_kes_company, bpjs_tk_company, notes
)
SELECT e.id, pg_temp.demo_period(m.off),
       (date_trunc('month', CURRENT_DATE) + make_interval(months => m.off))::date,
       (date_trunc('month', CURRENT_DATE) + make_interval(months => m.off + 1))::date - 1,
       e.seniority, CASE e.no % 3 WHEN 0 THEN 'K/1' WHEN 1 THEN 'TK/0' ELSE 'K/0' END,
       '00.000.000.0-000.' || lpad(e.no::text, 3, '0'), '0000000000' || lpad(e.no::text, 6, '0'),
       e.position, e.department, s.basic,
       CASE WHEN e.department IN ('IT', 'Operations') THEN (e.no + m.off + 3) % 4 * 150000 ELSE 0 END,
       CASE WHEN e.department = 'Sales' THEN round(s.basic * 0.12, -4) ELSE 0 END, 0,
       round(s.basic * 0.03, -3), round(least(s.basic, 12000000) * 0.01), round(least(s.basic, 10000000) * 0.03),
       0, round(least(s.basic, 12000000) * 0.04), round(s.basic * 0.0624), 'Demo payroll data'
FROM demo_emp e
CROSS JOIN generate_series(-3, -1) AS m(off)
CROSS JOIN LATERAL (
  SELECT CASE e.seniority WHEN 'Junior' THEN 6500000 WHEN 'Intermediate' THEN 9500000 WHEN 'Senior' THEN 14500000
                          WHEN 'Lead' THEN 18000000 WHEN 'Manager' THEN 25000000 ELSE 40000000 END::numeric
         + (e.no % 5) * 250000 AS basic
) s
WHERE e.join_date < (date_trunc('month', CURRENT_DATE) + make_interval(months => m.off))::date;

-- --------------------------------------------------
-- Activity log
-- --------------------------------------------------
INSERT INTO public.admin_activity_log (actor_employee_id, actor_role, action, entity_type, entity_id, details, created_at)
SELECT a.actor, e.role, a.action, a.entity_type, a.entity_id,
       a.details || '{"demo_seed": true}'::jsonb, now() - make_interval(hours => a.hours)
FROM (VALUES
  ('EMP-0001', 'organization.config.update',      'app_settings',                 'dept_positions', '{}'::jsonb, 700),
  ('EMP-0003', 'competency.config.save',          'competency_config',            'QA Engineer',    '{"competencies": 5}'::jsonb, 620),
  ('EMP-0005', 'pip.generate.from_kpi',           'pip_plan',                     'EMP-0017',       '{"employee_name": "Doni Kurniawan"}'::jsonb, 600),
  ('EMP-0003', 'kpi.governance.approval_rule',    'app_setting',                  'kpi_hr_approval_required', '{"enabled": true}'::jsonb, 480),
  ('EMP-0003', 'kpi.target.approve',              'employee_kpi_target_version',  'EMP-0009',       '{}'::jsonb, 330),
  ('EMP-0004', 'assessment.manager.submit',       'assessment',                   'EMP-0007',       '{"employee_name": "Nia Permata"}'::jsonb, 290),
  ('EMP-0004', 'recruitment_card.move',           'recruitment_pipeline',         'Bagus Permadi',  '{"stage": "offer"}'::jsonb, 72),
  ('EMP-0004', 'probation.review.update',         'probation_review',             'EMP-0027',       '{"employee_name": "Dimas Aditya"}'::jsonb, 70),
  ('EMP-0005', 'kpi.targets.submit_for_approval', 'employee_kpi_target_version',  'EMP-0014',       '{"employee_name": "Maya Safitri", "status": "pending"}'::jsonb, 50),
  ('EMP-0006', 'submit_leave_request',            'leave_request',                'EMP-0006',       '{}'::jsonb, 24),
  ('EMP-0004', 'kpi.record.create',               'kpi_record',                   'EMP-0006',       '{"employee_name": "Raka Pratama"}'::jsonb, 5)
) AS a(actor, action, entity_type, entity_id, details, hours)
JOIN demo_emp e ON e.id = a.actor;

-- --------------------------------------------------
-- Employment contracts and expiry reminders
-- --------------------------------------------------
-- Demo employment contracts. Dates are relative to CURRENT_DATE.
-- No contract on purpose: EMP-0023 and EMP-0026.
-- PKWT: ends_in = days until the end date; start_ago NULL means since joining.
INSERT INTO public.employment_contracts
  (id, employee_id, contract_type, contract_number, start_date, end_date, status, renewed_from_id, notes, created_by)
SELECT md5('hris-demo:contract:prev:' || e.employee_id)::uuid, e.employee_id, 'PKWT',
       'NDC/PKWT/' || right(e.employee_id, 4) || '/1', e.join_date, CURRENT_DATE - 321, 'renewed', NULL,
       'First fixed-term contract.', 'EMP-0003'
FROM public.employees e
WHERE e.employee_id = 'EMP-0019' AND lower(e.auth_email) LIKE '%@demo.local'
ON CONFLICT DO NOTHING;

INSERT INTO public.employment_contracts
  (id, employee_id, contract_type, contract_number, start_date, end_date, status, renewed_from_id, notes, created_by)
SELECT md5('hris-demo:contract:' || e.employee_id)::uuid, e.employee_id,
       CASE WHEN p.employee_id IS NULL THEN 'PKWTT' ELSE 'PKWT' END,
       'NDC/' || CASE WHEN p.employee_id IS NULL THEN 'PKWTT' ELSE 'PKWT' END || '/' || right(e.employee_id, 4)
         || CASE WHEN p.employee_id = 'EMP-0019' THEN '/2' ELSE '/1' END,
       COALESCE(CURRENT_DATE - p.start_ago, e.join_date),
       CURRENT_DATE + p.ends_in,
       'active',
       CASE WHEN p.employee_id = 'EMP-0019' THEN md5('hris-demo:contract:prev:EMP-0019')::uuid END,
       '', 'EMP-0003'
FROM public.employees e
LEFT JOIN (VALUES
  ('EMP-0010', 370,          -5),
  ('EMP-0012', NULL::int,    12),
  ('EMP-0016', NULL::int,    25),
  ('EMP-0019', 320,          45),
  ('EMP-0022', NULL::int,    80),
  ('EMP-0017', 165,         200),
  ('EMP-0025',  65,         300)
) AS p(employee_id, start_ago, ends_in) ON p.employee_id = e.employee_id
WHERE e.employee_id LIKE 'EMP-%' AND lower(e.auth_email) LIKE '%@demo.local'
  AND e.employee_id NOT IN ('EMP-0023', 'EMP-0026')
ON CONFLICT DO NOTHING;

SELECT public.run_expiry_reminders();

-- --------------------------------------------------
-- Onboarding and offboarding checklists
-- --------------------------------------------------
-- Lifecycle demo rows (merged into the demo seed transaction; re-runnable).
DO $$
DECLARE
  v_on  UUID := '11fec000-0000-4000-8000-000000000001';
  v_off UUID := '11fec000-0000-4000-8000-000000000002';
  v_id  UUID;
BEGIN
  -- Active onboarding, about 60% done with one overdue task.
  IF NOT EXISTS (SELECT 1 FROM public.lifecycle_processes WHERE employee_id = 'EMP-0028') THEN
    v_id := public.lifecycle_start_internal('EMP-0028', 'onboarding', v_on, CURRENT_DATE - 40, NULL, 'EMP-0003');
    UPDATE public.lifecycle_tasks
       SET status = 'done', completed_by = assignee_employee_id, completed_at = due_date + TIME '10:00'
     WHERE process_id = v_id AND sort_order IN (10, 20, 40, 50, 60);
    -- Keep one future task next to the overdue ones.
    UPDATE public.lifecycle_tasks SET due_date = CURRENT_DATE + 5 WHERE process_id = v_id AND sort_order = 80;
    UPDATE public.lifecycle_tasks SET due_date = CURRENT_DATE + 2 WHERE process_id = v_id AND sort_order = 30;
  END IF;

  -- Completed onboarding.
  IF NOT EXISTS (SELECT 1 FROM public.lifecycle_processes WHERE employee_id = 'EMP-0029') THEN
    v_id := public.lifecycle_start_internal('EMP-0029', 'onboarding', v_on, CURRENT_DATE - 150, NULL, 'EMP-0003');
    UPDATE public.lifecycle_tasks
       SET status = 'done', completed_by = assignee_employee_id, completed_at = due_date + TIME '10:00'
     WHERE process_id = v_id;
    UPDATE public.lifecycle_processes SET completed_at = (CURRENT_DATE - 118) + TIME '10:00' WHERE id = v_id;
  END IF;

  -- Active offboarding (resignation), shared with the employee.
  IF NOT EXISTS (SELECT 1 FROM public.lifecycle_processes WHERE employee_id = 'EMP-0019') THEN
    v_id := public.lifecycle_start_internal('EMP-0019', 'offboarding', v_off, CURRENT_DATE + 14, 'resignation', 'EMP-0003', TRUE);
    UPDATE public.lifecycle_tasks
       SET status = 'done', completed_by = 'EMP-0003', completed_at = NOW() - INTERVAL '2 days'
     WHERE process_id = v_id AND sort_order = 10;
  END IF;
END $$;

-- --------------------------------------------------
-- Demo notifications
-- --------------------------------------------------
-- Demo notifications (approvals). Triggers skip the seed because it has no signed-in user.
-- Keys match the trigger keys where possible, so re-running never duplicates.

-- HR: everything currently waiting.
SELECT public.notify_employee('EMP-0003', 'leave', 'Leave request to review',
  e.name || ' requested leave from ' || to_char(r.start_date, 'DD Mon YYYY') || ' to ' || to_char(r.end_date, 'DD Mon YYYY') || '.',
  'records-approvals', r.id::text, 'leave:' || r.id || ':pending')
FROM public.leave_requests r JOIN public.employees e ON e.employee_id = r.employee_id
WHERE r.status = 'pending' ORDER BY r.created_at DESC LIMIT 2;

SELECT public.notify_employee('EMP-0003', 'headcount', 'Headcount request to review',
  e.name || ' requested ' || h.requested_count || ' x ' || h.position || ' (' || h.department || ').',
  'records-approvals', h.id::text, 'headcount:' || h.id || ':pending')
FROM public.headcount_requests h JOIN public.employees e ON e.employee_id = h.requested_by
WHERE h.approval_status = 'pending' AND h.request_code LIKE 'HCR-DEMO-%';

-- Managers: pending leave of their direct reports.
SELECT public.notify_employee(e.manager_id, 'leave', 'Leave request to review',
  e.name || ' requested leave from ' || to_char(r.start_date, 'DD Mon YYYY') || ' to ' || to_char(r.end_date, 'DD Mon YYYY') || '.',
  'records-approvals', r.id::text, 'leave:' || r.id || ':pending')
FROM public.leave_requests r JOIN public.employees e ON e.employee_id = r.employee_id
WHERE r.status = 'pending' AND e.manager_id IN ('EMP-0004', 'EMP-0005');

-- Employee: one unread decision and one older read item.
SELECT public.notify_employee('EMP-0006', 'leave', 'Leave request approved',
  'Your leave from ' || to_char(CURRENT_DATE - 14, 'DD Mon YYYY') || ' to ' || to_char(CURRENT_DATE - 13, 'DD Mon YYYY') || ' was approved.',
  'records-leave', NULL, 'demo:raka:leave');
SELECT public.notify_employee('EMP-0006', 'signature', 'Document to sign',
  'A document is waiting for your signature.', 'records-signatures', NULL, 'demo:raka:signature');
UPDATE public.notifications
SET read_at = NOW() - INTERVAL '2 days', created_at = NOW() - INTERVAL '3 days'
WHERE dedupe_key = 'demo:raka:signature';

-- --------------------------------------------------
-- Shifts and overtime
-- --------------------------------------------------
-- Demo shifts, assignments and overtime. Dates are relative to CURRENT_DATE.
INSERT INTO public.work_shifts (id, name, start_time, end_time, break_minutes, grace_minutes)
VALUES
  (md5('demo:shift:regular')::uuid, 'Regular', '08:00', '17:00', 60, 15),
  (md5('demo:shift:early')::uuid,   'Early',   '07:00', '16:00', 60, 10),
  (md5('demo:shift:late')::uuid,    'Late',    '13:00', '22:00', 60, 10)
ON CONFLICT (id) DO NOTHING;

-- Operations team, last week to next week. Past days stay on Regular so they
-- match the seeded attendance punches.
INSERT INTO public.shift_assignments (employee_id, shift_id, work_date, created_by)
SELECT e.employee_id,
       md5('demo:shift:' || CASE
             WHEN d::date <= CURRENT_DATE THEN 'regular'
             WHEN e.employee_id IN ('EMP-0021') THEN 'early'
             WHEN e.employee_id IN ('EMP-0022') THEN 'late'
             ELSE 'regular' END)::uuid,
       d::date, 'EMP-0003'
FROM public.employees e
CROSS JOIN generate_series(
  (date_trunc('week', CURRENT_DATE) - interval '7 days'),
  (date_trunc('week', CURRENT_DATE) + interval '13 days'),
  interval '1 day') d
WHERE e.employee_id IN ('EMP-0009', 'EMP-0021', 'EMP-0022', 'EMP-0023')
  AND extract(isodow FROM d) < 6
ON CONFLICT (employee_id, work_date) DO UPDATE SET shift_id = EXCLUDED.shift_id;

INSERT INTO public.overtime_requests
  (id, employee_id, work_date, start_time, end_time, reason, status, approver_id, decided_at, decision_note)
SELECT md5('demo:overtime:' || v.no)::uuid, v.employee_id, CURRENT_DATE + v.day_offset,
       v.start_time::time, v.end_time::time, v.reason, v.status, v.approver_id,
       CASE WHEN v.approver_id IS NULL THEN NULL ELSE now() - interval '1 day' END, v.note
FROM (VALUES
  ( 1, 'EMP-0006', -12, '18:00', '21:00', 'Release hardening',            'approved', 'EMP-0004', NULL),
  ( 2, 'EMP-0007',  -9, '22:00', '01:00', 'Database cutover after hours', 'approved', 'EMP-0004', NULL),
  ( 3, 'EMP-0008',  -6, '17:30', '19:30', 'Quarter-end proposals',        'approved', 'EMP-0005', NULL),
  ( 4, 'EMP-0009',  -4, '17:00', '20:00', 'Month-end stock report',       'approved', 'EMP-0002', NULL),
  ( 5, 'EMP-0021',  -3, '17:00', '19:00', 'Order backlog',                'rejected', 'EMP-0002', 'Move to tomorrow morning'),
  ( 6, 'EMP-0014',  -2, '18:00', '20:00', 'Client presentation',          'approved', 'EMP-0005', NULL),
  ( 7, 'EMP-0006',   1, '17:30', '20:30', 'Payment integration testing',  'pending',  NULL,       NULL),
  ( 8, 'EMP-0022',   2, '22:00', '00:30', 'Warehouse stock take',         'pending',  NULL,       NULL),
  ( 9, 'EMP-0015',   2, '17:00', '19:00', 'Trade show preparation',       'pending',  NULL,       NULL),
  (10, 'EMP-0029',   3, '17:00', '21:00', 'Regression run',               'pending',  NULL,       NULL)
) AS v(no, employee_id, day_offset, start_time, end_time, reason, status, approver_id, note)
JOIN public.employees e ON e.employee_id = v.employee_id
ON CONFLICT (id) DO NOTHING;

-- --------------------------------------------------
-- Performance review cycles
-- --------------------------------------------------
-- Demo performance reviews: one released cycle and one open cycle. Re-runnable.
DELETE FROM public.review_cycles WHERE id IN (md5('hris-demo:review:past')::uuid, md5('hris-demo:review:open')::uuid);

INSERT INTO public.review_cycles (id, name, period_start, period_end, due_date, questions, min_responses, status,
  created_by, created_at, opened_at, closed_at, released_at)
SELECT md5('hris-demo:review:' || v.k)::uuid, v.name, v.ps, v.pe, v.due,
  '[{"key":"q1","text":"Delivers quality work on time"},
    {"key":"q2","text":"Takes ownership and follows through"},
    {"key":"q3","text":"Communicates clearly and openly"},
    {"key":"q4","text":"Collaborates and supports teammates"},
    {"key":"q5","text":"Solves problems and adapts to change"},
    {"key":"q6","text":"Grows their skills and helps others grow"}]'::jsonb,
  3, v.status, 'EMP-0003', v.opened - interval '2 days', v.opened, v.closed, v.released
FROM (VALUES
  ('past', 'Mid-Year Review (demo)',
   (date_trunc('month', CURRENT_DATE) - interval '6 months')::date, (date_trunc('month', CURRENT_DATE) - interval '1 month' - interval '1 day')::date,
   CURRENT_DATE - 20, 'released', now() - interval '40 days', now() - interval '18 days', now() - interval '12 days'),
  ('open', 'Quarterly 360 Review (demo)',
   (date_trunc('month', CURRENT_DATE) - interval '3 months')::date, CURRENT_DATE,
   CURRENT_DATE + 10, 'open', now() - interval '4 days', NULL::timestamptz, NULL::timestamptz)
) AS v(k, name, ps, pe, due, status, opened, closed, released);

INSERT INTO public.review_participants (id, cycle_id, employee_id, final_rating, final_summary, released_at, acknowledged_at)
SELECT md5('hris-demo:review:p:' || v.k || ':' || v.emp)::uuid, md5('hris-demo:review:' || v.k)::uuid, v.emp,
  v.rating, v.summary,
  CASE WHEN v.k = 'past' THEN now() - interval '12 days' END,
  CASE WHEN v.ack THEN now() - interval '9 days' END
FROM (VALUES
  ('past', 'EMP-0004', 4, 'Strong year leading the team. Delegate more of the release work next period.', TRUE),
  ('past', 'EMP-0006', 4, 'Solid delivery on the design system. Next step: own a feature end to end.', FALSE),
  ('past', 'EMP-0007', 5, 'Consistently excellent backend work and mentoring.', TRUE),
  ('past', 'EMP-0008', 3, 'Meets expectations. Focus on keeping the pipeline up to date.', TRUE),
  ('past', 'EMP-0010', 4, 'Reliable quality gate for every release.', FALSE),
  ('past', 'EMP-0014', 5, 'Exceeded targets and helped onboard new account executives.', TRUE),
  ('open', 'EMP-0004', NULL, NULL, FALSE),
  ('open', 'EMP-0006', NULL, NULL, FALSE),
  ('open', 'EMP-0007', NULL, NULL, FALSE),
  ('open', 'EMP-0010', NULL, NULL, FALSE),
  ('open', 'EMP-0011', NULL, NULL, FALSE),
  ('open', 'EMP-0012', NULL, NULL, FALSE)
) AS v(k, emp, rating, summary, ack);

INSERT INTO public.review_assignments (id, participant_id, reviewer_employee_id, relationship, status, submitted_at)
SELECT md5('hris-demo:review:a:' || v.k || ':' || v.emp || ':' || v.reviewer)::uuid,
  md5('hris-demo:review:p:' || v.k || ':' || v.emp)::uuid, v.reviewer, v.rel, v.status,
  CASE WHEN v.status = 'submitted' THEN CASE WHEN v.k = 'past' THEN now() - interval '22 days' ELSE now() - interval '1 day' END END
FROM (
  -- Past cycle: self and manager for everyone, all submitted.
  SELECT 'past' AS k, p.emp, p.emp AS reviewer, 'self' AS rel, 'submitted' AS status
  FROM (VALUES ('EMP-0004'), ('EMP-0006'), ('EMP-0007'), ('EMP-0008'), ('EMP-0010'), ('EMP-0014')) p(emp)
  UNION ALL
  SELECT 'past', e.employee_id, e.manager_id, 'manager', 'submitted' FROM public.employees e
  WHERE e.employee_id IN ('EMP-0004', 'EMP-0006', 'EMP-0007', 'EMP-0008', 'EMP-0010', 'EMP-0014')
  UNION ALL
  SELECT 'past', v.emp, v.reviewer, v.rel, 'submitted' FROM (VALUES
    ('EMP-0004', 'EMP-0006', 'report'), ('EMP-0004', 'EMP-0007', 'report'),
    ('EMP-0004', 'EMP-0010', 'report'), ('EMP-0004', 'EMP-0011', 'report'),
    ('EMP-0006', 'EMP-0007', 'peer'), ('EMP-0006', 'EMP-0010', 'peer'), ('EMP-0006', 'EMP-0011', 'peer'),
    ('EMP-0007', 'EMP-0006', 'peer'), ('EMP-0007', 'EMP-0010', 'peer'), ('EMP-0007', 'EMP-0013', 'peer'),
    ('EMP-0014', 'EMP-0015', 'peer'), ('EMP-0014', 'EMP-0016', 'peer')
  ) v(emp, reviewer, rel)
  UNION ALL
  -- Open cycle: mixed progress; Raka and the engineering manager still have work.
  SELECT 'open', v.emp, v.reviewer, v.rel, v.status FROM (VALUES
    ('EMP-0004', 'EMP-0004', 'self', 'pending'), ('EMP-0004', 'EMP-0002', 'manager', 'pending'),
    ('EMP-0004', 'EMP-0006', 'report', 'pending'), ('EMP-0004', 'EMP-0007', 'report', 'submitted'),
    ('EMP-0004', 'EMP-0010', 'report', 'submitted'),
    ('EMP-0006', 'EMP-0006', 'self', 'draft'), ('EMP-0006', 'EMP-0004', 'manager', 'pending'),
    ('EMP-0006', 'EMP-0007', 'peer', 'submitted'), ('EMP-0006', 'EMP-0010', 'peer', 'submitted'),
    ('EMP-0006', 'EMP-0011', 'peer', 'pending'),
    ('EMP-0007', 'EMP-0007', 'self', 'submitted'), ('EMP-0007', 'EMP-0004', 'manager', 'draft'),
    ('EMP-0007', 'EMP-0006', 'peer', 'pending'), ('EMP-0007', 'EMP-0010', 'peer', 'submitted'),
    ('EMP-0010', 'EMP-0010', 'self', 'submitted'), ('EMP-0010', 'EMP-0004', 'manager', 'submitted'),
    ('EMP-0010', 'EMP-0006', 'peer', 'pending'),
    ('EMP-0011', 'EMP-0011', 'self', 'pending'), ('EMP-0011', 'EMP-0004', 'manager', 'pending'),
    ('EMP-0012', 'EMP-0012', 'self', 'submitted'), ('EMP-0012', 'EMP-0004', 'manager', 'pending')
  ) v(emp, reviewer, rel, status)
) v
WHERE v.reviewer IS NOT NULL;

INSERT INTO public.review_answers (assignment_id, question_key, rating, comment)
SELECT a.id, q ->> 'key',
  3 + (('x' || substr(md5(a.id::text || (q ->> 'key')), 1, 4))::bit(16)::int % 3),
  CASE q ->> 'key'
    WHEN 'q1' THEN (ARRAY['Work is dependable and well tested.', 'Delivers on time, even under pressure.', 'Good output; estimates could be tighter.'])
      [1 + ('x' || substr(md5(a.id::text), 1, 4))::bit(16)::int % 3]
    WHEN 'q3' THEN (ARRAY['Explains trade-offs clearly.', 'Would like earlier updates when blocked.', 'Open to feedback and easy to work with.'])
      [1 + ('x' || substr(md5(a.id::text), 5, 4))::bit(16)::int % 3]
    ELSE '' END
FROM public.review_assignments a
JOIN public.review_participants p ON p.id = a.participant_id
JOIN public.review_cycles c ON c.id = p.cycle_id
CROSS JOIN LATERAL jsonb_array_elements(c.questions) q
WHERE c.id IN (md5('hris-demo:review:past')::uuid, md5('hris-demo:review:open')::uuid)
  AND a.status IN ('submitted', 'draft');

SELECT public.notify_employee(r.reviewer_employee_id, 'review_assigned', 'Performance reviews to complete',
  'You have reviews in "Quarterly 360 Review (demo)".', 'records-reviews',
  md5('hris-demo:review:open'), 'review_open:' || md5('hris-demo:review:open')::uuid)
FROM (
  SELECT DISTINCT a.reviewer_employee_id FROM public.review_assignments a
  JOIN public.review_participants p ON p.id = a.participant_id
  WHERE p.cycle_id = md5('hris-demo:review:open')::uuid AND a.status IN ('pending', 'draft')
) r;

COMMIT;
