// HR changes a punch. A reason is required and every change is kept.
import { state } from '../lib/store.js';
import { escapeHTML, debugError } from '../lib/utils.js';
import { openSidePanel } from '../lib/sidePanel.js';
import { validateFields } from '../lib/fieldErrors.js';
import { formatDateTime, toLocalInput } from '../lib/format.js';
import { correctAttendance, fetchCorrections } from './data/attendance.js';
import * as notify from '../lib/notify.js';

const typeName = type => (type === 'clock_out' ? 'Clock out' : 'Clock in');
const personName = id => state.db?.[id]?.name || id || '-';

function historyHtml(rows) {
    if (!rows.length) return '<p class="text-muted small mb-0">Not corrected before.</p>';
    return `<ul class="list-unstyled small mb-0">${rows.map(row => `
        <li class="mb-2">
            <strong>${escapeHTML(personName(row.corrected_by))}</strong> on ${escapeHTML(formatDateTime(row.created_at))}<br>
            ${escapeHTML(typeName(row.old_event_type))} ${escapeHTML(formatDateTime(row.old_event_time))}
            changed to ${escapeHTML(typeName(row.new_event_type))} ${escapeHTML(formatDateTime(row.new_event_time))}<br>
            <span class="text-muted">${escapeHTML(row.reason)}</span>
        </li>`).join('')}</ul>`;
}

/** @returns {Promise<boolean>} true when the punch changed */
export async function openCorrection(record) {
    let history;
    try {
        history = historyHtml(await fetchCorrections(record.id));
    } catch (error) {
        debugError('[attendance] corrections:', error);
        history = '<p class="text-danger small mb-0">Earlier corrections did not load.</p>';
    }
    const option = type => `<option value="${type}" ${record.event_type === type ? 'selected' : ''}>${typeName(type)}</option>`;

    const saved = await openSidePanel({
        title: `Correct a punch for ${personName(record.employee_id)}`,
        saveLabel: 'Save correction',
        html: `
            <label class="form-label" for="att-fix-type">Type</label>
            <select id="att-fix-type" class="form-select mb-3">${option('clock_in')}${option('clock_out')}</select>
            <label class="form-label" for="att-fix-time">Date and time</label>
            <input type="datetime-local" id="att-fix-time" class="form-control mb-3" value="${toLocalInput(record.event_time)}">
            <label class="form-label" for="att-fix-reason">Reason</label>
            <textarea id="att-fix-reason" class="form-control mb-4" rows="3" maxlength="500" placeholder="Forgot to clock out, left at 17:30"></textarea>
            <h3 class="h6 fw-bold">Earlier corrections</h3>
            ${history}`,
        onSave: async (body, showError) => {
            const eventType = body.querySelector('#att-fix-type').value;
            const eventTime = body.querySelector('#att-fix-time').value;
            const reason = body.querySelector('#att-fix-reason').value.trim();
            const valid = validateFields(body, [
                ['#att-fix-time', !eventTime, 'Enter the date and time.'],
                ['#att-fix-time', new Date(eventTime) > new Date(), 'This time is in the future.'],
                ['#att-fix-reason', reason.length < 3, 'Say why the punch is being changed.'],
            ]);
            if (!valid) return false;
            try {
                await correctAttendance(record.id, { eventType, eventTime, reason });
                return true;
            } catch (error) {
                debugError('[attendance] correct:', error);
                showError(/own attendance|HR can correct/i.test(error?.message || '')
                    ? error.message.replace(/^Access denied:\s*/i, '')
                    : 'The correction was not saved. Try again.');
                return false;
            }
        },
    });
    if (saved) await notify.success('Punch corrected.');
    return saved;
}
