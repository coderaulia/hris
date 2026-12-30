// Earlier versions of a document template: compare with the current one, restore.
import { state } from '../lib/store.js';
import { escapeHTML, debugError } from '../lib/utils.js';
import { openSidePanel } from '../lib/sidePanel.js';
import { formatDateTime } from '../lib/format.js';
import * as notify from '../lib/notify.js';
import { fetchHrTemplateHistory } from './data/hr-documents.js';

/** Line by line difference. @returns {Array<{type: 'same'|'added'|'removed', text: string}>} */
export function diffLines(before, after) {
    const a = String(before || '').split('\n');
    const b = String(after || '').split('\n');
    const common = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0));
    for (let i = a.length - 1; i >= 0; i--) {
        for (let j = b.length - 1; j >= 0; j--) {
            common[i][j] = a[i] === b[j] ? common[i + 1][j + 1] + 1 : Math.max(common[i + 1][j], common[i][j + 1]);
        }
    }
    const lines = [];
    let i = 0;
    let j = 0;
    while (i < a.length || j < b.length) {
        if (i < a.length && j < b.length && a[i] === b[j]) { lines.push({ type: 'same', text: a[i] }); i++; j++; }
        else if (i < a.length && (j >= b.length || common[i + 1][j] >= common[i][j + 1])) { lines.push({ type: 'removed', text: a[i] }); i++; }
        else { lines.push({ type: 'added', text: b[j] }); j++; }
    }
    return lines;
}

const MARKS = { same: ' ', added: '+', removed: '−' };

function diffHtml(version, current) {
    const lines = diffLines(version, current);
    if (lines.every(line => line.type === 'same')) return '<p class="text-muted small">The body is the same as the current one.</p>';
    return `<pre class="template-diff">${lines.map(line =>
        `<span class="diff-${line.type}">${MARKS[line.type]} ${escapeHTML(line.text) || '&nbsp;'}</span>`).join('')}</pre>`;
}

/**
 * @param {object} options
 * @param {object} options.template the saved template row
 * @param {(blocks: unknown[]) => string} options.toText body blocks to plain text
 * @param {(version: object) => Promise<void>} options.restore
 * @returns {Promise<boolean>} true when a version was restored
 */
export async function openTemplateHistory({ template, toText, restore }) {
    let versions;
    try {
        versions = await fetchHrTemplateHistory(template.id);
    } catch (error) {
        debugError('[documents] template history:', error);
        await notify.error('Earlier versions did not load. Try again.');
        return false;
    }
    const current = toText(template.body_json);
    const who = id => state.db?.[id]?.name || id || 'the system';
    let chosen = versions[0] || null;

    const list = versions.map((version, index) => `
        <label class="list-group-item d-flex gap-2">
            <input class="form-check-input flex-shrink-0" type="radio" name="template-version" value="${index}" data-nodirty ${index ? '' : 'checked'}>
            <span><strong>${escapeHTML(version.template_name)}</strong><br>
                <span class="text-muted small">Used until ${escapeHTML(formatDateTime(version.replaced_at))}, replaced by ${escapeHTML(who(version.replaced_by))}</span></span>
        </label>`).join('');

    const pending = openSidePanel({
        title: `History of ${template.template_name}`,
        saveLabel: 'Restore this version',
        canSave: versions.length > 0,
        html: versions.length ? `
            <div class="list-group mb-3">${list}</div>
            <p class="small text-muted mb-2">Lines marked − are only in the chosen version. Lines marked + are only in the current one.</p>
            <div id="template-diff">${diffHtml(toText(chosen.body_json), current)}</div>`
            : '<p class="text-muted">No earlier version yet. One is kept each time you save a change.</p>',
        onSave: async (_body, showError) => {
            try {
                await restore(chosen);
                return true;
            } catch (error) {
                debugError('[documents] restore template:', error);
                showError('The version was not restored. Try again.');
                return false;
            }
        },
    });

    document.querySelector('.side-panel-body')?.addEventListener('change', event => {
        if (event.target.name !== 'template-version') return;
        chosen = versions[Number(event.target.value)];
        document.getElementById('template-diff').innerHTML = diffHtml(toText(chosen.body_json), current);
    });
    return pending;
}
