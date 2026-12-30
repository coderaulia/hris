# Database Schema

Updated: 2026-05-08

This is the working schema map for application code and QA. The authoritative SQL remains `complete-setup.sql` plus the canonical migration chain in `scripts/support/canonical-migration-chain.mjs`.

## Bootstrap Rule

Fresh Supabase environments run:

1. `complete-setup.sql`
2. the canonical migrations listed in `docs/fresh-supabase-setup.md`
3. optional seed data from `supabase/01_dummy_seed.sql`

Every released schema change must have a numbered migration under `migrations/`.

## Core Tables

| Table | Purpose | Main Access |
|---|---|---|
| `app_settings` | Branding, org settings, document settings | anon read for bootstrap, authenticated scoped writes |
| `employees` | Employee identity, org role, auth link, document identity fields | RLS scoped by role and employee |
| `admin_activity_log` | Audit trail for admin and document actions | leadership read, app insert |
| `competency_config` | Position competency definitions | manager/HR/superadmin scoped |
| `employee_assessments` | Assessment snapshots | employee scope |
| `employee_assessment_scores` | Assessment score rows | assessment scope |
| `employee_assessment_history` | Assessment history events | employee scope |
| `employee_training_records` | Training log records (`pending` until approved) | employee scope |
| `kpi_definitions` | KPI definition catalog | governed by category scope |
| `kpi_definition_versions` | KPI definition version history | authenticated |
| `employee_kpi_target_versions` | Employee target version history | authenticated |
| `kpi_records` | Monthly KPI values | employee scope |
| `kpi_weight_profiles` | KPI weighting profiles | authenticated read, admin-managed |
| `kpi_weight_items` | KPI weighting items | authenticated read, admin-managed |
| `employee_performance_scores` | Performance score snapshots | employee scope |
| `probation_reviews` | Probation review headers | employee scope |
| `probation_qualitative_items` | Probation qualitative rows | review scope |
| `probation_monthly_scores` | Monthly probation scores | role scoped |
| `probation_attendance_records` | Probation attendance deductions | role scoped |
| `pip_plans` | Performance improvement plans | employee scope |
| `pip_actions` | PIP actions | plan scope |

## Dashboard Views

| View | Purpose |
|---|---|
| `dashboard_summary` | Single-row aggregate of active employees, on-probation count, active PIPs, KPI pending approvals, failed notifications, open hires |
| `dashboard_probation_expiry` | Ordered list of employees approaching probation end with `days_remaining` |
| `dashboard_assessment_coverage` | Per-department assessment coverage counts and `coverage_pct` |

Created by `migrations/20260409_dashboard_server_views.sql`. Security-invoker views; RLS on base tables applies.

## Manpower Tables And Views

| Relation | Purpose |
|---|---|
| `manpower_plans` | Planned, approved, and filled headcount rows |
| `headcount_requests` | Manager/HR headcount request workflow |
| `recruitment_pipeline` | Candidate cards linked to approved headcount requests |
| `manpower_plan_overview` | Plan rows with derived gap fields |
| `headcount_request_overview` | Requests with hired and pipeline totals |
| `recruitment_pipeline_overview` | Candidate cards joined with request, owner, urgency, and aging data |

Current optional aggregate views not yet created: `manpower_funnel_summary`, `manpower_gap_by_department`.

## HR Documents Tables

| Table | Purpose |
|---|---|
| `hr_document_templates` | Editable document templates |
| `hr_document_reference_options` | Contract, SP, payroll, and legal reference options |
| `hr_payroll_records` | Reusable employee/month payroll rows for payslip import |
| `hr_document_archive` | Generated-document archive metadata and storage path |
| `document_signature_requests` | E-signature request-to-sign rows linking an archived document to signers |

`hr_payroll_records` is created by `migrations/20260429_hr_payroll_records.sql` and is unique by `(employee_id, payroll_period)`.

`hr_document_archive` is created by `migrations/20260507_hr_document_archive.sql`. Key columns: `id`, `employee_id`, `document_type`, `filename`, `storage_path`, `generated_by`, `generated_at`, `metadata` (JSONB), and `created_at`. PDFs are stored in the private `hr-document-archive` Supabase Storage bucket in Supabase mode and the Laravel private local disk under `hr-document-archive/{archive_id}/...` in Laravel mode.

`document_signature_requests` is created by `migrations/20260614_document_signatures.sql` (Supabase only; Laravel adapter returns graceful stubs). Key columns: `id`, `archive_id` (FK → `hr_document_archive`, `ON DELETE CASCADE`), `signer_employee_id`, `signer_role` (`employee|manager|hr`), `status` (`pending|signed|declined`), `signature_type` (`uploaded|drawn|typed`), `signature_storage_path`, denormalized `document_filename`/`document_type`/`employee_name`/`archive_storage_path` (so signers see context without HR-only archive access), `signed_at`, `decline_reason`, `created_by`, timestamps. RLS: HR/superadmin manage all; a signer may read and act on their own row only while `pending`. Uploaded signature images live in the private `document-signatures` bucket under `{signer_employee_id}/{request_id}.png`. The `can_read_signature_archive_object(name)` SECURITY DEFINER helper plus a storage policy let a signer read only the specific archived PDF they were asked to sign.

## Live Attendance Tables

| Relation | Purpose |
|---|---|
| `attendance_work_sites` | Optional geofence anchors (`latitude`, `longitude`, `radius_m`, `active`) |
| `attendance_records` | One immutable row per clock event |
| `attendance_daily` | Per employee per day view: `first_clock_in`, `last_clock_out`, `punch_count`, `worked_minutes` |

Created by `migrations/20260615_live_attendance.sql`. `attendance_records` key columns: `id`, `employee_id` (TEXT), `event_type` (`clock_in|clock_out`), `event_time`, `latitude`, `longitude`, `accuracy_m`, `address`, `photo_storage_path`, `work_site_id` (FK → `attendance_work_sites`, `ON DELETE SET NULL`), `within_geofence`, `device_info` (JSONB), `note`, `corrected_by`, `created_at`.

RLS: employee inserts/reads own; manager reads team (via `employees` join on `manager_id`/department, mirroring `kpi_records`); HR/superadmin read all, update (corrections), and delete. Employee punches are immutable — no employee `UPDATE`/`DELETE`. Selfies live in the private `attendance-photos` bucket under `{employee_id}/{YYYY-MM-DD}/{record_id}.jpg` (employee reads own folder; HR/superadmin read all). `attendance_daily` is a security-invoker view computing the work date in `Asia/Jakarta`. Supabase only; the Laravel adapter returns graceful stubs.

## People Operations Tables

Supabase only; the Laravel adapter returns graceful stubs.

| Relation | Purpose |
|---|---|
| `notifications` | In-app notifications. Users read, mark, and delete only their own; rows are created only by database functions |
| `public_holidays` | Holiday calendar skipped when counting leave and scheduled days. All read, HR manages |
| `employment_contracts` | Contract register; one active contract per employee, history kept through `renewed_from_id` |
| `expiring_employment_items` | View of contracts and probation periods ending within 90 days |
| `expiry_reminder_log` | Sent reminders, so none is sent twice |
| `work_shifts`, `shift_assignments` | Shift catalog and one shift per employee per date. Default without an assignment: Mon-Fri 08:00-17:00 |
| `overtime_requests` | Overtime requests; `planned_minutes` is computed by the database |
| `lifecycle_templates`, `lifecycle_template_tasks` | Reusable onboarding and offboarding checklists |
| `lifecycle_processes`, `lifecycle_tasks` | Running checklists |
| `lifecycle_process_private` | Offboarding reason and HR note, readable by HR only |
| `review_cycles`, `review_participants` | Review cycles, final ratings, and acknowledgements |
| `review_assignments`, `review_answers` | A reviewer reads only their own rows. Everyone else uses `get_review_results()`, which hides peer and report feedback while the cycle is open or below `min_responses` |

`leave_requests.days_count` and the `leave_balances` day columns are `NUMERIC(5,1)`; a half day is `0.5`.

## Added 20261231 to 20270107

| Migration | Change |
|---|---|
| `20261231_kpi_approval_guard` | Triggers on KPI definitions, versions, targets, and `employees` keep a manager from applying or editing approved KPI values when HR approval is required |
| `20270101_attendance_corrections` | `attendance_records.correction_reason`, `corrected_at`; `attendance_corrections` history table; `correct_attendance()` |
| `20270102_leave_attachment_required` | Trigger rejects a leave request without the attachment its type requires |
| `20270103_document_template_history` | `hr_document_template_history`, filled by a trigger on each template change |
| `20270104_signature_methods` | `signature_type` is `uploaded`, `drawn`, or `typed` |
| `20270105_default_shift` | `work_shifts.is_default`, at most one |
| `20270106_kpi_delete_guard` | With HR approval required, a manager can delete only a KPI definition that was never approved |
| `20270107_leave_attachment_exists` | The required leave attachment must exist in `leave-attachments` |

## Schema Safety Rules

- Verify table and column names in SQL/migrations before writing queries.
- Use additive migrations only.
- Keep grants aligned with frontend table usage; `npm run qa:hardening` audits this.
- Do not put service-role credentials in frontend code or frontend hosting env.
