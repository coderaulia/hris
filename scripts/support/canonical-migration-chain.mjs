import fs from 'node:fs';
import path from 'node:path';

export const CANONICAL_MIGRATION_CHAIN = Object.freeze([
    'migrations/20260307_performance_foundation.sql',
    'migrations/20260308_probation_workflow.sql',
    'migrations/20260308_role_scope_access.sql',
    'migrations/20260308_kpi_governance.sql',
    'migrations/20260309_security_qa_hardening.sql',
    'migrations/20260408_data_api_grants.sql',
    'migrations/20260409_drop_legacy_employee_assessment_columns.sql',
    'migrations/20260409_manpower_planning.sql',
    'migrations/20260409_dashboard_server_views.sql',
    'migrations/20260417_hr_documents_foundation.sql',
    'migrations/20260429_hr_payroll_records.sql',
    'migrations/20260507_hr_document_archive.sql',
    'migrations/20260614_document_signatures.sql',
    'migrations/20260615_live_attendance.sql',
    'migrations/20260615_attendance_geofence_trigger.sql',
    'migrations/20260615_leave_management.sql',
    'migrations/20261226_hr_read_employees.sql',
    'migrations/20261227_notifications_core.sql',
    'migrations/20261228_employment_contracts.sql',
    'migrations/20261228_dashboard_open_hires.sql',
    'migrations/20261228_hr_read_performance_data.sql',
    'migrations/20261228_leave_half_day_holidays.sql',
    'migrations/20261228_lifecycle_checklists.sql',
    'migrations/20261228_approval_notifications.sql',
    'migrations/20261228_overtime_shifts.sql',
    'migrations/20261228_protect_own_reviews.sql',
    'migrations/20261228_review_cycles.sql',
    'migrations/20261229_protect_own_performance.sql',
    'migrations/20261230_hr_edit_and_approval_rules.sql',
    'migrations/20261231_kpi_approval_guard.sql',
    'migrations/20270101_attendance_corrections.sql',
    'migrations/20270102_leave_attachment_required.sql',
    'migrations/20270103_document_template_history.sql',
    'migrations/20270104_signature_methods.sql',
    'migrations/20270105_default_shift.sql',
    'migrations/20270106_kpi_delete_guard.sql',
    'migrations/20270107_leave_attachment_exists.sql',
]);

function assertFilesExist(repoRoot, relativePaths) {
    const missing = relativePaths
        .map(relPath => ({
            relPath,
            absPath: path.join(repoRoot, relPath),
        }))
        .filter(item => !fs.existsSync(item.absPath))
        .map(item => item.relPath);

    if (missing.length > 0) {
        throw new Error(`Canonical migration chain is missing files: ${missing.join(', ')}`);
    }
}

export function getCanonicalSchemaSqlFiles(repoRoot) {
    const relativePaths = [
        'complete-setup.sql',
        ...CANONICAL_MIGRATION_CHAIN,
    ];
    assertFilesExist(repoRoot, relativePaths);
    return relativePaths.map(relPath => path.join(repoRoot, relPath));
}

export function getCanonicalBootstrapSqlFiles(repoRoot) {
    const relativePaths = [
        'complete-setup.sql',
        ...CANONICAL_MIGRATION_CHAIN,
        'supabase/01_dummy_seed.sql',
    ];
    assertFilesExist(repoRoot, relativePaths);
    return relativePaths.map(relPath => path.join(repoRoot, relPath));
}
