# Schema Discipline

## One Deterministic Pattern

This repository uses exactly two schema entrypoints:

1. `complete-setup.sql`
   Fresh-environment bootstrap snapshot.

2. `migrations/YYYYMMDD_description.sql`
   Append-only incremental schema changes for every change after the bootstrap snapshot.

Rollback companions may use `migrations/YYYYMMDD_description.rollback.sql`. They are recovery
scripts, not bootstrap entrypoints, and are excluded from the forward migration chain.

Rollback scripts should be applied newest-first as a reverse chain. They may drop tables, revoke
grants, and remove seeded settings that later migrations depend on, so do not run an older rollback
while newer migrations remain active unless a recovery plan explicitly accounts for those
dependencies.

There should be no other schema SQL entrypoints in the repository.

## Rules

### 1. Every schema change needs a numbered migration
- New table
- Altered column
- New policy
- Changed grant
- New function used by RLS
- New index

If the database behavior changes, a migration file must be added in `migrations/`.

### 2. `complete-setup.sql` is the fresh-install snapshot
Use it to bring up a brand-new environment in one pass.

It should reflect the latest expected schema and security model for a clean install.

### 3. Migrations remain append-only
Do not rewrite old migrations unless they are broken and unreleased.

For released schema changes, add a new migration instead of mutating prior migration history.

### 4. No parallel bootstrap files
Do not add additional SQL bootstrap files under `supabase/`, `scripts/`, or other folders.

That creates drift between environments and makes deployments non-deterministic.

## Fresh Environment Flow

1. Run `complete-setup.sql`
2. Run the canonical migration chain in this exact order:
   - `migrations/20260307_performance_foundation.sql`
   - `migrations/20260308_probation_workflow.sql`
   - `migrations/20260308_role_scope_access.sql`
   - `migrations/20260308_kpi_governance.sql`
   - `migrations/20260309_security_qa_hardening.sql`
   - `migrations/20260408_data_api_grants.sql`
   - `migrations/20260409_drop_legacy_employee_assessment_columns.sql`
   - `migrations/20260409_manpower_planning.sql`
   - `migrations/20260409_dashboard_server_views.sql`
   - `migrations/20260417_hr_documents_foundation.sql`
   - `migrations/20260429_hr_payroll_records.sql`
   - `migrations/20260507_hr_document_archive.sql`
   - `migrations/20260614_document_signatures.sql`
   - `migrations/20260615_live_attendance.sql`
   - `migrations/20260615_attendance_geofence_trigger.sql`
   - `migrations/20260615_leave_management.sql`
   - `migrations/20261226_hr_read_employees.sql`
   - `migrations/20261227_notifications_core.sql`
   - `migrations/20261228_employment_contracts.sql`
   - `migrations/20261228_dashboard_open_hires.sql`
   - `migrations/20261228_hr_read_performance_data.sql`
   - `migrations/20261228_leave_half_day_holidays.sql`
   - `migrations/20261228_lifecycle_checklists.sql`
   - `migrations/20261228_approval_notifications.sql`
   - `migrations/20261228_overtime_shifts.sql`
   - `migrations/20261228_protect_own_reviews.sql`
   - `migrations/20261228_review_cycles.sql`
   - `migrations/20261229_protect_own_performance.sql`
   - `migrations/20261230_hr_edit_and_approval_rules.sql`

This is the only supported database bootstrap path.

The bootstrap/audit scripts now consume this exact chain directly, so docs and automation stay aligned.

## CI Guardrails

`npm run qa:hardening` now enforces:

- schema SQL only exists in allowed locations
- migration naming and transaction wrappers
- rollback migration naming and transaction wrappers
- RLS policy expectations
- Data API grants for anon/authenticated roles

If any of these fail, CI should block deployment.
