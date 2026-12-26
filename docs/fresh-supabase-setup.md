# Fresh Supabase Setup

Use this guide for a brand-new Supabase project when you want a clean working demo environment for the HR app.

## Fresh Install Rule

For a brand-new project:

1. start with [complete-setup.sql](../complete-setup.sql)
2. then run only the active migrations below
3. finish with [01_dummy_seed.sql](../supabase/01_dummy_seed.sql)

Do not use files inside [migrations/archive](../migrations/archive) for a normal fresh install.

## Run Order

Run these SQL files in Supabase SQL Editor in this exact order:

1. [complete-setup.sql](../complete-setup.sql)
2. [20260307_performance_foundation.sql](../migrations/20260307_performance_foundation.sql)
3. [20260308_probation_workflow.sql](../migrations/20260308_probation_workflow.sql)
4. [20260308_role_scope_access.sql](../migrations/20260308_role_scope_access.sql)
5. [20260308_kpi_governance.sql](../migrations/20260308_kpi_governance.sql)
6. [20260309_security_qa_hardening.sql](../migrations/20260309_security_qa_hardening.sql)
7. [20260408_data_api_grants.sql](../migrations/20260408_data_api_grants.sql)
8. [20260409_drop_legacy_employee_assessment_columns.sql](../migrations/20260409_drop_legacy_employee_assessment_columns.sql)
9. [20260409_manpower_planning.sql](../migrations/20260409_manpower_planning.sql)
10. [20260409_dashboard_server_views.sql](../migrations/20260409_dashboard_server_views.sql)
11. [20260417_hr_documents_foundation.sql](../migrations/20260417_hr_documents_foundation.sql)
12. [20260429_hr_payroll_records.sql](../migrations/20260429_hr_payroll_records.sql)
13. [20260507_hr_document_archive.sql](../migrations/20260507_hr_document_archive.sql)
14. [20260614_document_signatures.sql](../migrations/20260614_document_signatures.sql)
15. [20260615_live_attendance.sql](../migrations/20260615_live_attendance.sql)
16. [20260615_attendance_geofence_trigger.sql](../migrations/20260615_attendance_geofence_trigger.sql)
17. [20260615_leave_management.sql](../migrations/20260615_leave_management.sql)
18. [20261226_hr_read_employees.sql](../migrations/20261226_hr_read_employees.sql)
19. [20261227_notifications_core.sql](../migrations/20261227_notifications_core.sql)
20. [20261228_employment_contracts.sql](../migrations/20261228_employment_contracts.sql)
21. [20261228_dashboard_open_hires.sql](../migrations/20261228_dashboard_open_hires.sql)
22. [20261228_hr_read_performance_data.sql](../migrations/20261228_hr_read_performance_data.sql)
23. [20261228_leave_half_day_holidays.sql](../migrations/20261228_leave_half_day_holidays.sql)
24. [20261228_lifecycle_checklists.sql](../migrations/20261228_lifecycle_checklists.sql)
25. [20261228_approval_notifications.sql](../migrations/20261228_approval_notifications.sql)
26. [20261228_overtime_shifts.sql](../migrations/20261228_overtime_shifts.sql)
27. [20261228_protect_own_reviews.sql](../migrations/20261228_protect_own_reviews.sql)
28. [20261228_review_cycles.sql](../migrations/20261228_review_cycles.sql)
29. [20261229_protect_own_performance.sql](../migrations/20261229_protect_own_performance.sql)
30. [20261230_hr_edit_and_approval_rules.sql](../migrations/20261230_hr_edit_and_approval_rules.sql)
31. [01_dummy_seed.sql](../supabase/01_dummy_seed.sql)

## Migration Notes

- The main [migrations](../migrations) folder contains the active upgrade chain and rollback companions.
- Older split migrations and one-off repair/bootstrap helpers were moved to [migrations/archive](../migrations/archive).
- `20260409_drop_legacy_employee_assessment_columns.sql` stays in the fresh path because the frontend now expects assessment and training data from normalized tables, not the old mirror columns on `employees`.
- `20260429_hr_payroll_records.sql` adds reusable employee/month payroll rows for HR Documents payslip CSV import.
- `20260507_hr_document_archive.sql` adds generated-document archive metadata plus the private Supabase Storage bucket and policies.
- `20260614_document_signatures.sql` adds the e-signature `document_signature_requests` table with RLS, the private `document-signatures` storage bucket, and a signer-scoped read policy for assigned archive PDFs.
- `20260615_live_attendance.sql` adds the `attendance_work_sites` and `attendance_records` tables, the `attendance_daily` summary view, and the private `attendance-photos` storage bucket, all RLS-scoped (employee self, manager team, HR/superadmin all).
- `20260615_attendance_geofence_trigger.sql` adds a `BEFORE INSERT` trigger on `attendance_records` that recomputes `within_geofence` and `work_site_id` server-side using Haversine distance in PL/pgSQL, preventing clients from spoofing geofence status.
- `20260615_leave_management.sql` adds `leave_types` (seeded with 4 Indonesian leave types), `leave_balances`, `leave_requests` tables, `leave_balance_overview` view, `apply_leave_balance_delta` RPC, and the private `leave-attachments` storage bucket with full RLS.
- `20261226_hr_read_employees.sql` lets HR users read every employee row. It is read-only.
- `20261227_notifications_core.sql` adds the `notifications` table and the internal `notify_employee()` helper. Every module below that sends notifications needs it.
- `20261228_employment_contracts.sql` adds the PKWT/PKWTT/PKHL contract register and expiry reminders. Reminders run daily when `pg_cron` is enabled before this migration; otherwise they run when HR or a manager opens Contracts.
- `20261228_dashboard_open_hires.sql` makes the dashboard Open Hires number count unfilled approved headcount.
- `20261228_hr_read_performance_data.sql` gives HR users read access to KPI, assessment, training, PIP, and activity log rows.
- `20261228_leave_half_day_holidays.sql` stores leave days as `NUMERIC(5,1)`, adds `public_holidays`, and blocks self-approval of leave. Half-day requests saved earlier keep their old value of 1 day.
- `20261228_lifecycle_checklists.sql` adds onboarding and offboarding templates, processes, and tasks.
- `20261228_approval_notifications.sql` adds notification triggers for leave, KPI, headcount, probation, PIP, and signature events.
- `20261228_overtime_shifts.sql` adds shifts, shift assignments, and overtime requests.
- `20261228_protect_own_reviews.sql` stops employees from editing their own probation and PIP records through the API.
- `20261228_review_cycles.sql` adds review cycles with anonymous peer and direct-report feedback.
- `20261229_protect_own_performance.sql` stops employees from editing their own KPI results, scores, manager
  assessment, training status, and the profile fields that feed them. Deploy the matching app build
  with it.
- `20261230_hr_edit_and_approval_rules.sql` lets HR edit employee rows (not superadmins), blocks
  approving your own KPI or headcount request, and moves leave balance updates into the database.
  Deploy the matching app build with it.
- Local bootstrap and QA audit scripts now use this same canonical chain directly, so the documented order and automation are locked together.

## What The Seed Includes

All dates are relative to the day the seed runs, so the demo stays current. Re-run the file to
refresh the dates; it rebuilds the demo employees and their data. It aborts if the database holds any
employee whose `auth_email` is not `@demo.local`. Never run it against a real database.

- app settings and org structure
- 29 fictional employees across IT, Sales, Marketing, Operations, HR, and Finance, covering every role
- competency config for every seeded position below the leadership team
- 32 KPI definitions with weight profiles, plus targets, records, and scores for the last 6 months and
  the current month
- pending KPI approvals (1 definition change, 3 target changes)
- manager and self assessments with history; 5 employees are left without a manager assessment on purpose
- training records and 3 months of payroll rows (illustrative amounts)
- three probation cases, one active PIP, and one completed PIP
- manpower plans, headcount requests, and recruitment cards
- leave requests and balances, two work sites, and 3 weeks of attendance (no selfie photos)
- contracts with expiry reminders, shifts and overtime, onboarding and offboarding checklists, one
  released and one open review cycle, public holidays, and notifications
- a few activity-log entries

Generated-document archive and e-signature rows are not seeded because they need real PDF files in
Storage. Generate a document in the app to demo those.

## Important Auth Note

The SQL seed prepares `employees.auth_email`, but it does not create Supabase Auth users. That part still has to be done in Supabase Authentication.

Create these users manually in `Supabase -> Authentication -> Users` if you want to log into the app immediately.
For an online demo, choose new passwords: the ones in `scripts/e2e/bootstrap-local-supabase.mjs` are public.

- `superadmin@demo.local`
- `director@demo.local`
- `hr@demo.local`
- `eng.manager@demo.local`
- `sales.manager@demo.local`
- `raka.frontend@demo.local`
- `nia.backend@demo.local`
- `bima.sales@demo.local`
- `tari.ops@demo.local`

After creating each Auth user:

- keep the email exactly the same as the seeded `auth_email`
- you can leave `auth_id` blank in the employee row at first
- the app will auto-link `auth_id` on first successful sign-in
- do not try to manually update `auth_id` unless you intentionally bypass the employee guard trigger

## Recommended First Login

1. Create the auth user for `superadmin@demo.local`
2. Sign into the app with that account
3. Open Settings and confirm branding, org setup, and users are visible
4. Then create the remaining auth users only if you want to test role-specific flows

## After bootstrap

Before using the app locally or in production:

1. Copy [.env.example](../.env.example) to `.env`
2. Fill in `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, and `VITE_AUTH_REDIRECT_URL`
3. Deploy Edge Functions using [supabase-functions-deploy.md](supabase-functions-deploy.md) if you need managed users, auth callback normalization, notifications, or server-side exports.

## Alternative: Laravel Backend

If you prefer using a PHP-based API instead of Supabase Edge Functions, you can use the **Laravel Backend** located in the `backend/` directory.

- The Laravel backend connects to the same Supabase Postgres instance.
- It provides a centralized security layer (`EmployeeScopeService`) and replaces the need for some Edge Functions.
- To use it, follow the setup instructions in [backend/README.md](../backend/README.md) and set `VITE_BACKEND_TYPE=laravel` in your `.env`.
