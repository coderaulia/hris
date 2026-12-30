// Slide-in panel for long forms, so the page behind stays readable.
import * as notify from './notify.js';

const open = new Set();

export function closeSidePanels() {
    [...open].forEach(close => close(false));
}

/**
 * @param {object} options
 * @param {string} options.title
 * @param {string} options.html escaped markup for the form
 * @param {string} [options.saveLabel]
 * @param {boolean} [options.canSave] false shows the content with only a Close button
 * @param {(body: HTMLElement, showError: (message: string) => void) => Promise<boolean>} options.onSave
 *   resolve true to close the panel, false to keep it open
 * @returns {Promise<boolean>} true when saved
 */
export function openSidePanel({ title, html, saveLabel = 'Save', canSave = true, onSave }) {
    const opener = document.activeElement;
    const layer = document.createElement('div');
    layer.className = 'side-panel-layer';
    layer.innerHTML = `
        <div class="side-panel-backdrop"></div>
        <form class="side-panel" role="dialog" aria-modal="true" aria-labelledby="side-panel-title" tabindex="-1" novalidate>
            <header class="side-panel-head">
                <h2 id="side-panel-title"></h2>
                <button type="button" class="btn-close" data-panel="close" aria-label="Close"></button>
            </header>
            <div class="side-panel-body"></div>
            <footer class="side-panel-foot">
                <div class="side-panel-error" role="alert"></div>
                <button type="button" class="btn btn-outline-secondary" data-panel="close">Cancel</button>
                <button type="submit" class="btn btn-primary"></button>
            </footer>
        </form>`;
    const panel = layer.querySelector('.side-panel');
    const body = layer.querySelector('.side-panel-body');
    const errorEl = layer.querySelector('.side-panel-error');
    const saveBtn = layer.querySelector('[type="submit"]');
    layer.querySelector('#side-panel-title').textContent = title;
    body.innerHTML = html;
    saveBtn.textContent = saveLabel;
    if (!canSave) {
        saveBtn.remove();
        layer.querySelector('.side-panel-foot [data-panel="close"]').textContent = 'Close';
    }

    // Everything behind the panel stops taking focus and clicks.
    const behind = [...document.body.children].filter(el => !el.inert);
    behind.forEach(el => { el.inert = true; });
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    document.body.appendChild(layer);
    panel.focus();

    let dirty = false;
    let busy = false;
    const markDirty = event => { if (!event.target.hasAttribute?.('data-nodirty')) dirty = true; };
    body.addEventListener('input', markDirty);
    body.addEventListener('change', markDirty);

    return new Promise(resolve => {
        const close = saved => {
            open.delete(close);
            layer.remove();
            behind.forEach(el => { el.inert = false; });
            document.body.style.overflow = overflow;
            opener?.focus?.();
            resolve(saved);
        };
        open.add(close);

        const requestClose = async () => {
            if (busy) return;
            if (dirty && !await notify.confirm('What you typed has not been saved.', {
                title: 'Discard your changes?', confirmButtonText: 'Discard', cancelButtonText: 'Keep editing', danger: true,
            })) return;
            close(false);
        };

        layer.querySelector('.side-panel-backdrop').addEventListener('click', requestClose);
        layer.querySelectorAll('[data-panel="close"]').forEach(btn => btn.addEventListener('click', requestClose));
        panel.addEventListener('keydown', event => {
            if (event.key !== 'Escape') return;
            event.preventDefault();
            requestClose();
        });
        panel.addEventListener('submit', async event => {
            event.preventDefault();
            if (busy || !canSave) return;
            busy = true;
            saveBtn.disabled = true;
            saveBtn.textContent = 'Saving…';
            errorEl.textContent = '';
            let saved = false;
            try {
                saved = await onSave(body, message => { errorEl.textContent = message; });
            } catch (err) {
                console.error('[sidePanel] save failed:', err);
                errorEl.textContent = 'This could not be saved. Your entries are still here; try again.';
            }
            busy = false;
            if (saved) return close(true);
            saveBtn.disabled = false;
            saveBtn.textContent = saveLabel;
        });
    });
}
