// Loading, empty and error states for lists. All text passed in is escaped here.
import { escapeHTML } from './utils.js';

const bar = width => `<span class="skeleton" style="width:${width}%"></span>`;
const WIDTHS = [70, 45, 60, 35, 80];

export function skeletonRows(columns, rows = 3) {
    return Array.from({ length: rows }, (_, r) => `<tr aria-hidden="true">${Array.from({ length: columns }, (_, c) =>
        `<td>${bar(WIDTHS[(r + c) % WIDTHS.length])}</td>`).join('')}</tr>`).join('');
}

export function skeletonBlock(rows = 4) {
    return `<div class="p-3" role="status"><span class="visually-hidden">Loading…</span>${Array.from({ length: rows }, (_, r) =>
        `<div class="mb-3">${bar(WIDTHS[r % WIDTHS.length])}</div>`).join('')}</div>`;
}

// action: { label, attr } where attr is a data attribute name the caller listens for.
function state(icon, text, action, tone) {
    const button = action
        ? `<button type="button" class="btn btn-sm btn-outline-primary mt-2" data-${escapeHTML(action.attr)}>${escapeHTML(action.label)}</button>`
        : '';
    return `<div class="list-state ${tone}"><i class="bi ${icon}" aria-hidden="true"></i><p>${escapeHTML(text)}</p>${button}</div>`;
}

export const emptyState = ({ icon = 'bi-inbox', text, action }) => state(icon, text, action, '');
export const errorState = ({ text, attr = 'retry' }) =>
    state('bi-exclamation-triangle', text, { label: 'Try again', attr }, 'list-state-error');

export const emptyRow = (columns, options) => `<tr><td colspan="${columns}">${emptyState(options)}</td></tr>`;
export const errorRow = (columns, options) => `<tr><td colspan="${columns}">${errorState(options)}</td></tr>`;
