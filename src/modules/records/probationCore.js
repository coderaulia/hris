// ==================================================
// RECORDS PROBATION & PIP MODULE
// ==================================================

import { formatDate } from '../../lib/format.js';
import { state, isAdmin, isManager } from '../../lib/store.js';
import { downloadEdgeExportFile, requestProbationExport } from '../../lib/edge/exports.js';
import { requestPipNotification, requestProbationNotification } from '../../lib/edge/notifications.js';
import { openSidePanel } from '../../lib/sidePanel.js';
import { validateFields } from '../../lib/fieldErrors.js';
import { debugError, escapeHTML, escapeInlineArg, formatPeriod } from '../../lib/utils.js';
import {
    buildProbationDraft,
    saveProbationReview,
    saveProbationMonthlyScores,
    saveProbationAttendanceRecord,
    getProbationRuleConfig,
    getProbationAttendanceEventOptions,
    suggestProbationAttendanceDeduction,
} from '../data/probation.js';
import { savePipPlan, savePipActions } from '../data/pip.js';
import { calculateEmployeeWeightedKpiScore } from '../data/kpi.js';
import { logActivity } from '../data/activity.js';
import * as notify from '../../lib/notify.js';
import { getFilteredEmployeeIds } from '../../lib/reportFilters.js';
import { getProbationScoreBandClass } from '../../lib/uiContracts.js';

function getCurrentPeriodKey() {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
}

function getProbationPeriodFilter() {
    const input = document.getElementById('probation-period-filter');
    const val = input?.value || '';
    return /^\d{4}-(0[1-9]|1[0-2])$/.test(val) ? val : getCurrentPeriodKey();
}

function getPipThreshold() {
    const raw = document.getElementById('pip-threshold-input')?.value;
    const parsed = Number(raw);
    if (Number.isFinite(parsed) && parsed >= 0) return parsed;
    return Number(state.appSettings?.pip_threshold || 70) || 70;
}

function getProbationPassThreshold() {
    const rules = getProbationRules();
    const raw = document.getElementById('probation-pass-threshold-input')?.value;
    const parsed = Number(raw);
    if (Number.isFinite(parsed) && parsed >= 0) return Math.min(parsed, Number(rules.total_weight || 100));
    return Number(rules.pass_threshold || 75) || 75;
}
function scoreBadgeClass(score) {
    return getProbationScoreBandClass(score);
}

function toFixedScore(value, digits = 2) {
    const num = Number(value);
    if (!Number.isFinite(num)) return '0';
    return num.toFixed(digits);
}

function formatScoreLabel(value) {
    const num = Number(value);
    if (!Number.isFinite(num)) return '0';
    return Number.isInteger(num) ? String(num) : num.toFixed(1);
}

function getProbationRules() {
    return getProbationRuleConfig();
}

function getErrorMessage(error, fallback = 'Unknown error') {
    if (!error) return fallback;
    if (typeof error === 'string') return error;

    const parts = [
        error.message,
        error.details,
        error.hint,
        error.error_description,
    ]
        .filter(v => typeof v === 'string' && v.trim())
        .map(v => v.trim());

    if (parts.length === 0) return fallback;
    return [...new Set(parts)].join(' | ');
}

async function sendStatusNotification(requester, contextLabel) {
    try {
        const result = await requester();
        if (result?.delivered === false && result?.provider === 'unconfigured') {
            debugError(`${contextLabel} notification skipped: email provider is not configured.`);
        }
        return result;
    } catch (error) {
        debugError(`${contextLabel} notification failed:`, error);
        await notify.warn(`${contextLabel} saved, but notification delivery failed: ${getErrorMessage(error)}`);
        return null;
    }
}

function isHrOperator() {
    const role = String(state.currentUser?.role || '').toLowerCase();
    const deptRaw = state.currentUser?.department || state.db[state.currentUser?.id]?.department || '';
    const dept = String(deptRaw).toLowerCase();
    return role === 'hr'
        || dept === 'hr'
        || dept.includes('human resource')
        || dept.includes('human resources');
}

function canManageAttendance() {
    return isAdmin() || isHrOperator();
}

function getScopedProbationReviews() {
    const sourceRows = state.probationReviews || [];
    if (canManageAttendance()) return sourceRows;

    const scoped = new Set(getFilteredEmployeeIds());
    return sourceRows.filter(row => scoped.has(row.employee_id));
}

function getMonthlyRows(reviewId) {
    return (state.probationMonthlyScores || [])
        .filter(row => row.probation_review_id === reviewId)
        .sort((a, b) => Number(a.month_no || 0) - Number(b.month_no || 0));
}

function getAttendanceRows(reviewId) {
    return (state.probationAttendanceRecords || []).filter(row => row.probation_review_id === reviewId);
}

function suggestAttendanceDeduction(eventType, qty) {
    return suggestProbationAttendanceDeduction(eventType, qty, getProbationRules());
}

async function ensureProbationMonthlyRows(review, options = {}) {
    const persist = options.persist !== false;
    const existing = getMonthlyRows(review.id);
    const attendance = getAttendanceRows(review.id);
    const draft = buildProbationDraft(review.employee_id, existing, attendance);
    const payloadRows = draft.monthly_rows.map(row => ({
        ...row,
        probation_review_id: review.id,
    }));

    if (persist) {
        await saveProbationMonthlyScores(review.id, payloadRows);
        return buildProbationDraft(review.employee_id, getMonthlyRows(review.id), attendance);
    }

    return draft;
}

async function recomputeProbationReview(review, overrideRows = null, decisionOverride = null, summaryNoteOverride = null) {
    const attendance = getAttendanceRows(review.id);
    const baseRows = overrideRows || getMonthlyRows(review.id);
    const draft = buildProbationDraft(review.employee_id, baseRows, attendance);

    const payloadRows = draft.monthly_rows.map(row => ({
        ...row,
        probation_review_id: review.id,
    }));
    await saveProbationMonthlyScores(review.id, payloadRows);

    const updatedReview = await saveProbationReview({
        ...review,
        review_period_start: draft.review_period_start,
        review_period_end: draft.review_period_end,
        quantitative_score: draft.quantitative_score,
        qualitative_score: draft.qualitative_score,
        final_score: draft.final_score,
        decision: decisionOverride !== null ? decisionOverride : (review.decision || 'pending'),
        manager_notes: summaryNoteOverride !== null ? summaryNoteOverride : (review.manager_notes || ''),
    }, []);

    return {
        review: updatedReview,
        draft,
    };
}

export function renderProbationPipView() {
    const probationBody = document.getElementById('probation-reviews-body');
    const pipBody = document.getElementById('pip-plans-body');
    if (!probationBody || !pipBody) return;

    const attendanceBtn = document.getElementById('probation-attendance-btn');
    if (attendanceBtn) attendanceBtn.classList.toggle('d-none', !canManageAttendance());
    document.querySelectorAll('[data-probation-manage]').forEach(el => el.classList.toggle('d-none', !isManager() && !isAdmin()));

    const probationRows = getScopedProbationReviews()
        .slice()
        .sort((a, b) => String(b.reviewed_at || b.created_at || '').localeCompare(String(a.reviewed_at || a.created_at || '')));

    probationBody.innerHTML = '';
    if (probationRows.length === 0) {
        probationBody.innerHTML = '<tr><td colspan="4" class="text-center text-muted py-3">No probation reviews.</td></tr>';
    } else {
        probationRows.forEach(row => {
            const emp = state.db[row.employee_id];
            const monthly = buildProbationDraft(row.employee_id, getMonthlyRows(row.id), getAttendanceRows(row.id));
            const finalScore = Number(row.final_score ?? monthly.final_score ?? 0);
            const decision = String(row.decision || 'pending').toLowerCase();
            const decisionClass = decision === 'pass'
                ? 'bg-success'
                : decision === 'extend'
                    ? 'bg-warning text-dark'
                    : decision === 'fail'
                        ? 'bg-danger'
                        : 'bg-secondary';

            const monthlyPills = (monthly.monthly_rows || [])
                .map(m => `<span class="badge bg-light text-dark border me-1">M${m.month_no}: ${toFixedScore(m.monthly_total, 1)}</span>`)
                .join('');

            probationBody.innerHTML += `
            <tr>
                <td>
                    <div class="fw-bold">${escapeHTML(emp?.name || row.employee_id)}</div>
                    <div class="small text-muted">${escapeHTML(formatDate(row.review_period_start || monthly.review_period_start))} to ${escapeHTML(formatDate(row.review_period_end || monthly.review_period_end))}</div>
                    <div class="small mt-1">${monthlyPills}</div>
                </td>
                <td class="text-center">
                    <span class="badge ${scoreBadgeClass(finalScore)}">${toFixedScore(finalScore, 1)}</span>
                </td>
                <td class="text-center"><span class="badge ${decisionClass}">${escapeHTML(decision)}</span></td>
                <td class="text-end">
                    <div class="btn-group btn-group-sm">
                        <button class="btn btn-outline-primary" onclick="window.__app.reviewProbation('${escapeInlineArg(row.id)}')" title="Review Form" aria-label="Review Form">
                            <i class="bi bi-pencil"></i>
                        </button>
                        ${canManageAttendance() ? `
                        <button class="btn btn-outline-secondary" onclick="window.__app.addProbationAttendanceEntry('${escapeInlineArg(row.id)}')" title="Attendance Entry" aria-label="Attendance Entry">
                            <i class="bi bi-calendar-plus"></i>
                        </button>
                        ` : ''}
                    </div>
                </td>
            </tr>`;
        });
    }

    const scoped = new Set(getFilteredEmployeeIds());
    const pipRows = (state.pipPlans || [])
        .filter(row => scoped.has(row.employee_id))
        .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));

    pipBody.innerHTML = '';
    if (pipRows.length === 0) {
        pipBody.innerHTML = '<tr><td colspan="4" class="text-center text-muted py-3">No PIP plans.</td></tr>';
    } else {
        pipRows.forEach(plan => {
            const emp = state.db[plan.employee_id];
            const status = String(plan.status || 'active');
            const statusClass = status === 'completed'
                ? 'bg-success'
                : status === 'extended'
                    ? 'bg-warning text-dark'
                    : status === 'escalated'
                        ? 'bg-danger'
                        : status === 'cancelled'
                            ? 'bg-secondary'
                            : 'bg-primary';

            pipBody.innerHTML += `
            <tr>
                <td>
                    <div class="fw-bold">${escapeHTML(emp?.name || plan.employee_id)}</div>
                    <div class="small text-muted">${escapeHTML(plan.trigger_reason || '-')}</div>
                </td>
                <td>${escapeHTML(formatPeriod(plan.trigger_period))}</td>
                <td class="text-center"><span class="badge ${statusClass}">${escapeHTML(status)}</span></td>
                <td class="text-end">
                    <button class="btn btn-sm btn-outline-primary" onclick="window.__app.updatePipPlanStatus('${escapeInlineArg(plan.id)}')" title="Update Status" aria-label="Update Status">
                        <i class="bi bi-pencil"></i>
                    </button>
                </td>
            </tr>`;
        });
    }

    const probationBadge = document.getElementById('probation-count-badge');
    if (probationBadge) probationBadge.innerText = String(probationRows.length);

    const pipBadge = document.getElementById('pip-count-badge');
    if (pipBadge) pipBadge.innerText = String(pipRows.length);

    const periodInput = document.getElementById('probation-period-filter');
    if (periodInput && !periodInput.value) periodInput.value = getCurrentPeriodKey();

    const thresholdInput = document.getElementById('pip-threshold-input');
    if (thresholdInput && !thresholdInput.value) {
        thresholdInput.value = String(Number(state.appSettings?.pip_threshold || 70) || 70);
    }

    const passThresholdInput = document.getElementById('probation-pass-threshold-input');
    if (passThresholdInput && !passThresholdInput.value) {
        passThresholdInput.value = String(Number(getProbationRules().pass_threshold || 75) || 75);
    }
}

export async function generateProbationDrafts() {
    if (!isManager() && !isAdmin()) {
        await notify.error('Access denied.');
        return;
    }

    try {
        const scoped = getFilteredEmployeeIds();
        const now = new Date();
        let created = 0;
        let skipped = 0;

        for (const empId of scoped) {
            const emp = state.db[empId];
            if (!emp || emp.role !== 'employee' || !emp.join_date) {
                skipped++;
                continue;
            }

            const draft = buildProbationDraft(empId);
            if (!draft.review_period_start || draft.metric_count <= 0) {
                skipped++;
                continue;
            }

            const reviewEnd = new Date(`${draft.review_period_end}T23:59:59`);
            if (Number.isNaN(reviewEnd.getTime()) || now < reviewEnd) {
                skipped++;
                continue;
            }

            const already = (state.probationReviews || []).some(r =>
                r.employee_id === empId && r.review_period_start === draft.review_period_start
            );
            if (already) {
                skipped++;
                continue;
            }

            const savedReview = await saveProbationReview({
                employee_id: empId,
                review_period_start: draft.review_period_start,
                review_period_end: draft.review_period_end,
                quantitative_score: draft.quantitative_score,
                qualitative_score: draft.qualitative_score,
                final_score: draft.final_score,
                decision: 'pending',
                manager_notes: 'Auto-generated probation draft from first 3-month review window.',
            }, []);

            await saveProbationMonthlyScores(savedReview.id, draft.monthly_rows.map(row => ({
                ...row,
                probation_review_id: savedReview.id,
            })));

            created++;
        }

        await logActivity({
            action: 'probation.draft.generate',
            entityType: 'probation_review',
            entityId: 'bulk',
            details: { created, skipped },
        });

        renderProbationPipView();
        await notify.success(`Probation draft generation complete. Created: ${created}, Skipped: ${skipped}.`);
    } catch (error) {
        await notify.error(`Failed to generate probation drafts: ${getErrorMessage(error)}`);
    }
}
export async function reviewProbation(reviewId) {
    if (!isManager() && !isAdmin()) {
        await notify.error('Access denied.');
        return;
    }

    const review = (state.probationReviews || []).find(r => r.id === reviewId);
    if (!review) {
        await notify.error('Probation review not found.');
        return;
    }

    try {
    const seeded = await ensureProbationMonthlyRows(review);
    const rows = seeded.monthly_rows || [];
    const rules = getProbationRules();
    const passThreshold = getProbationPassThreshold();
    const workWeightLabel = formatScoreLabel(rules.work_weight);
    const managingWeightLabel = formatScoreLabel(rules.managing_weight);
    const attitudeWeightLabel = formatScoreLabel(rules.attitude_weight);
    const totalWeightLabel = formatScoreLabel(rules.total_weight);
    const managingMax = Number(rules.managing_weight || 0);
    const totalMax = Number(rules.total_weight || 100);
    const managingRubric = rules.managing_rubric || {};

    const field = (row, key, label, value, extra = 'readonly') => `
        <div class="col-6 col-sm">
            <label class="form-label small mb-1" for="pr-${key}-${row.month_no}">${label}</label>
            <input id="pr-${key}-${row.month_no}" class="form-control form-control-sm text-end" value="${value}" ${extra}>
        </div>`;
    const rubric = `Responsibility 0-${formatScoreLabel(managingRubric.responsibility_max)}, Innovation 0-${formatScoreLabel(managingRubric.innovation_max)}, Communication 0-${formatScoreLabel(managingRubric.communication_max)}`;
    const monthBlocks = rows.map(row => `
        <fieldset class="probation-month">
            <legend>Month ${row.month_no} <span>${escapeHTML(formatDate(row.period_start))} to ${escapeHTML(formatDate(row.period_end))}</span></legend>
            <div class="row g-2">
                ${field(row, 'work', `Work (${workWeightLabel})`, toFixedScore(row.work_performance_score, 2))}
                ${field(row, 'manage', `Managing (${managingWeightLabel})`, toFixedScore(row.managing_task_score, 2), `type="number" min="0" max="${managingWeightLabel}" step="0.1"`)}
                ${field(row, 'att', `Attitude (${attitudeWeightLabel})`, toFixedScore(row.attitude_score, 2))}
                ${field(row, 'ded', 'Deduction', toFixedScore(row.attendance_deduction, 2))}
                ${field(row, 'total', 'Total', toFixedScore(row.monthly_total, 2))}
            </div>
            <label class="form-label small mb-1 mt-2" for="pr-qual-${row.month_no}">Notes for the month</label>
            <textarea id="pr-qual-${row.month_no}" class="form-control form-control-sm" rows="2" placeholder="Achievements, behaviour and quality of work">${escapeHTML(row.manager_qualitative_text || '')}</textarea>
        </fieldset>
    `).join('');

        const selected = value => String(review.decision || 'pending') === value ? 'selected' : '';
        const html = `
            <p class="mb-1"><strong>${escapeHTML(state.db[review.employee_id]?.name || review.employee_id)}</strong></p>
            <p class="text-muted small">${escapeHTML(formatDate(seeded.review_period_start))} to ${escapeHTML(formatDate(seeded.review_period_end))}</p>
            <details class="small mb-3">
                <summary>How the score works</summary>
                <ul class="mt-2 mb-0">
                    <li>Work (${workWeightLabel}) comes from KPI records in each month.</li>
                    <li>Managing (${managingWeightLabel}) is yours to enter. Suggested split: ${rubric}.</li>
                    <li>Attitude (${attitudeWeightLabel}) comes from attendance deductions${canManageAttendance() ? '. Add an attendance entry to change it' : ''}.</li>
                    <li>Pass needs a final score of at least ${toFixedScore(passThreshold, 1)} out of ${totalWeightLabel}.</li>
                </ul>
            </details>
            ${monthBlocks}
            <label class="form-label fw-bold mb-1" for="pr-decision">Decision</label>
            <select id="pr-decision" class="form-select mb-3">
                <option value="pending" ${selected('pending')}>Pending</option>
                <option value="pass" ${selected('pass')}>Pass</option>
                <option value="extend" ${selected('extend')}>Extend</option>
                <option value="fail" ${selected('fail')}>Fail</option>
            </select>
            <label class="form-label fw-bold mb-1" for="pr-summary">Overall report</label>
            <textarea id="pr-summary" class="form-control" rows="4" placeholder="Result, strengths, weaknesses and any salary recommendation">${escapeHTML(review.manager_notes || '')}</textarea>
        `;

        let refreshed = null;
        let decision = 'pending';
        const saved = await openSidePanel({
            title: 'Probation review',
            html,
            saveLabel: 'Save review',
            onSave: async (body, showError) => {
                const read = id => body.querySelector(`#${id}`)?.value ?? '';
                const outOfRange = rows.map(row => {
                    const value = Number(read(`pr-manage-${row.month_no}`));
                    return [`#pr-manage-${row.month_no}`, !Number.isFinite(value) || value < 0 || value > managingMax,
                        `Enter 0 to ${formatScoreLabel(managingMax)}.`];
                });
                if (!validateFields(body, outOfRange)) return false;

                const collectedRows = rows.map(row => ({
                    ...row,
                    probation_review_id: review.id,
                    managing_task_score: Number(read(`pr-manage-${row.month_no}`)),
                    manager_qualitative_text: read(`pr-qual-${row.month_no}`).trim(),
                }));
                decision = read('pr-decision').trim() || 'pending';

                const totals = collectedRows.map(item => Math.max(0, Math.min(totalMax,
                    Number(item.work_performance_score || 0) + Number(item.managing_task_score || 0) + Number(item.attitude_score || 0))));
                const projected = totals.length ? totals.reduce((sum, score) => sum + score, 0) / totals.length : 0;
                if (decision === 'pass' && projected < passThreshold) {
                    showError(`Pass needs a final score of at least ${toFixedScore(passThreshold, 1)}. This review comes to ${toFixedScore(projected, 2)}.`);
                    return false;
                }

                refreshed = await recomputeProbationReview(review, collectedRows, decision, read('pr-summary').trim());
                return true;
            },
        });
        if (!saved || !refreshed) return;

    await logActivity({
        action: 'probation.review.update',
        entityType: 'probation_review',
        entityId: reviewId,
        details: {
            quantitative_score: refreshed.draft.quantitative_score,
            qualitative_score: refreshed.draft.qualitative_score,
            final_score: refreshed.draft.final_score,
            decision,
        },
    });

    if (String(decision || '').toLowerCase() !== 'pending') {
        await sendStatusNotification(
            () => requestProbationNotification(reviewId),
            'Probation review'
        );
    }

    renderProbationPipView();
    await notify.success('Probation review updated.');
    } catch (error) {
        await notify.error(`Failed to update probation review: ${getErrorMessage(error)}`);
    }
}

export async function addProbationAttendanceEntry(reviewId = '') {
    if (!canManageAttendance()) {
        await notify.error('Only HR/Superadmin can add attendance entries.');
        return;
    }

    const reviews = getScopedProbationReviews();
    if (reviews.length === 0) {
        await notify.warn('No probation review available. Generate drafts first.');
        return;
    }

    let selectedReviewId = reviewId;
    if (!selectedReviewId) {
        const options = {};
        reviews.forEach(r => {
            const emp = state.db[r.employee_id];
            options[r.id] = `${emp?.name || r.employee_id} (${formatDate(r.review_period_start)})`;
        });
        selectedReviewId = await notify.input({
            title: 'Select Probation Review',
            input: 'select',
            inputOptions: options,
            inputValue: Object.keys(options)[0],
            confirmButtonText: 'Next',
        });
        if (selectedReviewId === null) return;
    }

    const review = reviews.find(r => r.id === selectedReviewId);
    if (!review) {
        await notify.error('Probation review not found.');
        return;
    }

    try {
    const seeded = await ensureProbationMonthlyRows(review);
    const rules = getProbationRules();
    const eventOptions = getProbationAttendanceEventOptions(rules);
    const defaultEvent = Object.keys(eventOptions)[0] || 'other';
    const monthOptions = {};
    (seeded.monthly_rows || []).forEach(row => {
        monthOptions[String(row.month_no)] = `Month ${row.month_no} (${formatDate(row.period_start)} to ${formatDate(row.period_end)})`;
    });

    const monthRaw = await notify.input({
        title: 'Select Probation Month',
        input: 'select',
        inputOptions: monthOptions,
        inputValue: '1',
        confirmButtonText: 'Next',
    });
    if (monthRaw === null) return;
    const monthNo = Number(monthRaw);

    const targetMonth = (seeded.monthly_rows || []).find(r => Number(r.month_no) === monthNo);
    const eventDate = await notify.input({
        title: 'Attendance Event Date',
        input: 'text',
        inputPlaceholder: 'YYYY-MM-DD',
        inputValue: targetMonth?.period_start || '',
        confirmButtonText: 'Next',
        validate: value => /^\d{4}-\d{2}-\d{2}$/.test(String(value || '').trim()) ? null : 'Use YYYY-MM-DD format.',
    });
    if (eventDate === null) return;

    const eventType = await notify.input({
        title: 'Attendance Event Type',
        input: 'select',
        inputOptions: eventOptions,
        inputValue: defaultEvent,
        confirmButtonText: 'Next',
    });
    if (eventType === null) return;

    const qtyRaw = await notify.input({
        title: 'Event Quantity',
        input: 'number',
        inputValue: '1',
        inputLabel: 'How many occurrences?',
        confirmButtonText: 'Next',
        validate: value => {
            const n = Number(value);
            if (!Number.isFinite(n) || n < 0) return 'Quantity must be >= 0';
            return null;
        },
    });
    if (qtyRaw === null) return;
    const qty = Number(qtyRaw);

    const suggested = suggestAttendanceDeduction(String(eventType), qty);
    const deductionRaw = await notify.input({
        title: 'Deduction Points',
        input: 'number',
        inputValue: String(suggested),
        inputLabel: `Suggested by policy. Max monthly deduction: ${formatScoreLabel(rules.attendance?.monthly_cap)}.`,
        confirmButtonText: 'Next',
        validate: value => {
            const n = Number(value);
            if (!Number.isFinite(n) || n < 0) return 'Deduction must be >= 0';
            if (n > Number(rules.attendance?.monthly_cap || rules.attitude_weight || 0)) return `Deduction cannot exceed ${formatScoreLabel(rules.attendance?.monthly_cap || rules.attitude_weight || 0)}.`;
            return null;
        },
    });
    if (deductionRaw === null) return;

    const note = await notify.input({
        title: 'Attendance Note',
        input: 'textarea',
        inputValue: '',
        confirmButtonText: 'Save Entry',
    });
    if (note === null) return;

    await saveProbationAttendanceRecord({
        probation_review_id: review.id,
        month_no: monthNo,
        event_date: String(eventDate).trim(),
        event_type: String(eventType).trim(),
        qty,
        deduction_points: Number(deductionRaw),
        note: String(note || '').trim(),
        entered_by: state.currentUser?.id || null,
    });

    const currentReview = (state.probationReviews || []).find(r => r.id === review.id) || review;
    await recomputeProbationReview(currentReview);

    await logActivity({
        action: 'probation.attendance.add',
        entityType: 'probation_attendance',
        entityId: review.id,
        details: {
            month_no: monthNo,
            event_type: eventType,
            qty,
            deduction: Number(deductionRaw),
        },
    });

    renderProbationPipView();
    await notify.success('Attendance entry saved and probation score updated.');
    } catch (error) {
        await notify.error(`Failed to save attendance entry: ${getErrorMessage(error)}`);
    }
}

async function selectProbationReviewForExport(confirmButtonText) {
    const reviews = getScopedProbationReviews();
    if (reviews.length === 0) {
        await notify.warn('No probation review to export.');
        return null;
    }

    const options = {};
    reviews.forEach(review => {
        const employee = state.db[review.employee_id];
        options[review.id] = `${employee?.name || review.employee_id} (${formatDate(review.review_period_start)})`;
    });

    const selected = await notify.input({
        title: 'Select Probation Review to Export',
        input: 'select',
        inputOptions: options,
        inputValue: reviews[0]?.id || '',
        confirmButtonText,
    });
    if (selected === null) return null;

    const review = reviews.find(row => row.id === selected);
    if (!review) {
        await notify.error('Probation review not found.');
        return null;
    }

    return review;
}

export async function exportProbationPdf() {
    const review = await selectProbationReviewForExport('Export PDF');
    if (!review) return;

    try {
        const result = await requestProbationExport({
            reviewId: review.id,
            action: 'probation_pdf',
        });
        await downloadEdgeExportFile({
            signedUrl: result?.signed_url,
            filename: result?.filename,
        });
        await notify.success('Probation PDF exported.');
    } catch (error) {
        await notify.error(`Failed to export probation PDF: ${getErrorMessage(error)}`);
    }
}

export async function exportProbationCsv() {
    const review = await selectProbationReviewForExport('Export Excel');
    if (!review) return;

    try {
        const result = await requestProbationExport({
            reviewId: review.id,
            action: 'probation_excel',
        });
        await downloadEdgeExportFile({
            signedUrl: result?.signed_url,
            filename: result?.filename,
        });
        await notify.success('Probation Excel exported.');
    } catch (error) {
        await notify.error(`Failed to export probation Excel: ${getErrorMessage(error)}`);
    }
}
export async function generatePipPlans() {
    if (!isManager() && !isAdmin()) {
        await notify.error('Access denied.');
        return;
    }

    const period = getProbationPeriodFilter();
    const threshold = getPipThreshold();
    const scoped = getFilteredEmployeeIds();

    let created = 0;
    let skipped = 0;

    for (const empId of scoped) {
        const employee = state.db[empId];
        if (!employee || employee.role !== 'employee') {
            skipped++;
            continue;
        }

        const periodRecords = (state.kpiRecords || []).filter(r => r.employee_id === empId && r.period === period);
        if (periodRecords.length === 0) {
            skipped++;
            continue;
        }

        const summary = calculateEmployeeWeightedKpiScore(empId, periodRecords);
        const score = Number(summary.score || 0);
        if (score >= threshold) {
            skipped++;
            continue;
        }

        const existing = (state.pipPlans || []).find(plan =>
            plan.employee_id === empId
            && plan.trigger_period === period
            && ['active', 'extended'].includes(String(plan.status || 'active'))
        );
        if (existing) {
            skipped++;
            continue;
        }

        const startDate = new Date();
        const endDate = new Date(startDate);
        endDate.setDate(endDate.getDate() + 30);

        const plan = await savePipPlan({
            employee_id: empId,
            trigger_reason: `KPI score ${score.toFixed(1)} below threshold ${threshold}`,
            trigger_period: period,
            start_date: startDate.toISOString().slice(0, 10),
            target_end_date: endDate.toISOString().slice(0, 10),
            status: 'active',
            summary: 'Auto-generated PIP based on KPI performance below threshold.',
        });

        await savePipActions(plan.id, [
            {
                action_title: 'Weekly coaching check-in',
                action_detail: 'Manager and employee weekly review of KPI blockers and improvement plan.',
                due_date: endDate.toISOString().slice(0, 10),
                progress_pct: 0,
                status: 'todo',
                checkpoint_note: '',
            },
            {
                action_title: 'Submit KPI recovery target',
                action_detail: 'Employee submits measurable recovery target and execution steps.',
                due_date: endDate.toISOString().slice(0, 10),
                progress_pct: 0,
                status: 'todo',
                checkpoint_note: '',
            },
        ]);

        await sendStatusNotification(
            () => requestPipNotification(plan.id),
            'PIP plan'
        );

        created++;
    }

    await logActivity({
        action: 'pip.generate.from_kpi',
        entityType: 'pip_plan',
        entityId: period,
        details: {
            threshold,
            created,
            skipped,
            period,
        },
    });

    renderProbationPipView();
    await notify.success(`PIP generation complete. Created: ${created}, Skipped: ${skipped}.`);
}

export async function updatePipPlanStatus(planId) {
    if (!isManager() && !isAdmin()) {
        await notify.error('Access denied.');
        return;
    }

    const plan = (state.pipPlans || []).find(p => p.id === planId);
    if (!plan) {
        await notify.error('PIP plan not found.');
        return;
    }

    const status = await notify.input({
        title: 'Update PIP Status',
        input: 'select',
        inputOptions: {
            active: 'Active',
            completed: 'Completed',
            extended: 'Extended',
            escalated: 'Escalated',
            cancelled: 'Cancelled',
        },
        inputValue: String(plan.status || 'active'),
        confirmButtonText: 'Next',
    });
    if (status === null) return;

    const note = await notify.input({
        title: 'PIP Summary / Update Note',
        input: 'textarea',
        inputValue: String(plan.summary || ''),
        confirmButtonText: 'Save',
    });
    if (note === null) return;

    await savePipPlan({
        ...plan,
        status,
        summary: note,
        closed_at: ['completed', 'cancelled'].includes(String(status)) ? new Date().toISOString() : null,
    });

    await logActivity({
        action: 'pip.status.update',
        entityType: 'pip_plan',
        entityId: planId,
        details: {
            status,
        },
    });

    await sendStatusNotification(
        () => requestPipNotification(planId),
        'PIP status'
    );

    renderProbationPipView();
    await notify.success('PIP plan updated.');
}
