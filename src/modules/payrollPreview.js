// Shows what a payroll CSV will do before anything is saved.
import { escapeHTML, debugError } from '../lib/utils.js';
import { openSidePanel } from '../lib/sidePanel.js';

const EARNINGS = ['basic_salary', 'overtime', 'commission', 'bonus'];
const DEDUCTIONS = ['pph21', 'bpjs_kes', 'bpjs_tk', 'other_deduction'];
const rupiah = new Intl.NumberFormat('id-ID', { style: 'currency', currency: 'IDR', maximumFractionDigits: 0 });

const sum = (record, keys) => keys.reduce((total, key) => total + (Number(record?.[key]) || 0), 0);
export const netPay = record => sum(record, EARNINGS) - sum(record, DEDUCTIONS);
const keyOf = record => `${record.employee_id}|${record.payroll_period}`;

/**
 * @param {Array<{record: object, rowNumber: number, errors: string[]}>} rows
 * @returns rows with a status of 'new', 'overwrite' or 'error'
 */
export function reviewPayrollRows(rows, existing, people) {
    const saved = new Map((existing || []).map(record => [keyOf(record), record]));
    const seen = new Map();
    return rows.map(row => {
        const errors = [...row.errors];
        const { employee_id: id, payroll_period: period } = row.record;
        if (id && !people[id]) errors.push(`No employee has the ID ${id}.`);
        if (id && period) {
            const first = seen.get(keyOf(row.record));
            if (first) errors.push(`Same person and month as row ${first}.`);
            else seen.set(keyOf(row.record), row.rowNumber);
        }
        const before = saved.get(keyOf(row.record));
        return { ...row, errors, before, status: errors.length ? 'error' : before ? 'overwrite' : 'new' };
    });
}

const BADGES = {
    new: '<span class="badge bg-success">New</span>',
    overwrite: '<span class="badge bg-warning text-dark">Overwrites</span>',
    error: '<span class="badge bg-danger">Error</span>',
};

function rowHtml(row, people) {
    const { record } = row;
    const note = row.status === 'error'
        ? `<div class="text-danger small">${escapeHTML(row.errors.join(' '))}</div>`
        : row.status === 'overwrite' ? `<div class="text-muted small">Saved net pay is ${escapeHTML(rupiah.format(netPay(row.before)))}</div>` : '';
    return `<tr>
        <td>${row.rowNumber}</td>
        <td>${escapeHTML(people[record.employee_id]?.name || record.employee_id || '-')}<div class="text-muted small">${escapeHTML(record.payroll_period || '-')}</div></td>
        <td class="text-end">${escapeHTML(rupiah.format(netPay(record)))}${note}</td>
        <td>${BADGES[row.status]}</td>
    </tr>`;
}

/**
 * @param {object} options
 * @param {Array} options.rows parsed rows, each with its validation errors
 * @param {(records: object[]) => Promise<void>} options.save
 * @returns {Promise<boolean>} true when the rows were saved
 */
export function previewPayrollImport({ rows, existing, people, save }) {
    const reviewed = reviewPayrollRows(rows, existing, people);
    const count = status => reviewed.filter(row => row.status === status).length;
    const errors = count('error');
    // Errors first so they are not missed in a long file.
    const ordered = [...reviewed].sort((a, b) => Number(b.status === 'error') - Number(a.status === 'error') || a.rowNumber - b.rowNumber);

    return openSidePanel({
        title: 'Check payroll import',
        saveLabel: `Import ${reviewed.length} row(s)`,
        canSave: errors === 0,
        html: `
            <p class="mb-2">${count('new')} new, ${count('overwrite')} overwriting, ${errors} with errors.</p>
            ${errors ? '<div class="alert alert-danger py-2 small">Nothing is imported while a row has an error. Fix the file and choose it again.</div>' : ''}
            <div class="table-responsive">
                <table class="table table-sm align-middle" id="payroll-preview">
                    <thead><tr><th>Row</th><th>Employee</th><th class="text-end">Net pay</th><th>Result</th></tr></thead>
                    <tbody>${ordered.map(row => rowHtml(row, people)).join('')}</tbody>
                </table>
            </div>`,
        onSave: async (_body, showError) => {
            try {
                await save(reviewed.map(row => row.record));
                return true;
            } catch (error) {
                debugError('[payroll] import:', error);
                showError('Nothing was imported. Check that you are allowed to manage payroll, then try again.');
                return false;
            }
        },
    });
}
