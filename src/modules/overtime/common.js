import { state } from '../../lib/store.js';
import { escapeHTML, debugError } from '../../lib/utils.js';
import * as notify from '../../lib/notify.js';

export const employeeName = (id) => state.db?.[id]?.name || id || '-';

export const hhmm = (time) => String(time || '').slice(0, 5);

export function dayLabel(date) {
    return new Date(`${date}T00:00:00Z`).toLocaleDateString('en-GB', {
        weekday: 'short', day: '2-digit', month: 'short', timeZone: 'UTC',
    });
}

export function card(title, icon, body, actions = '') {
    return `<div class="card shadow-sm border-0 mb-3">
        <div class="card-header bg-white border-bottom py-2 d-flex justify-content-between align-items-center flex-wrap gap-2">
            <h6 class="m-0 fw-bold"><i class="bi bi-${icon} me-1"></i>${escapeHTML(title)}</h6>${actions}
        </div>
        ${body}
    </div>`;
}

export function table(headers, rows, emptyText) {
    const body = rows.length
        ? rows.join('')
        : `<tr><td colspan="${headers.length}" class="text-muted small">${escapeHTML(emptyText)}</td></tr>`;
    return `<div class="table-responsive">
        <table class="table table-sm table-hover align-middle mb-0">
            <thead class="table-light"><tr>${headers.map((h) => `<th class="text-nowrap">${escapeHTML(h)}</th>`).join('')}</tr></thead>
            <tbody>${body}</tbody>
        </table>
    </div>`;
}

export const spinner = '<div class="text-center text-muted py-4"><div class="spinner-border spinner-border-sm me-2"></div>Loading…</div>';

/** Run a user action; data-layer errors carry user-safe messages. */
export async function act(task, successMessage) {
    try {
        await task();
        if (successMessage) await notify.success(successMessage);
        return true;
    } catch (error) {
        debugError('[overtime] action failed:', error);
        await notify.error(error?.message || 'Something went wrong.');
        return false;
    }
}
