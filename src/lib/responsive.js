// Phone layout helpers. Views render their own markup at any time, so both
// watch the page instead of being called by each view.

// Label every cell with its column name; CSS turns the rows into cards on phones.
// Tables with controls in the header keep the normal layout, or those controls would vanish.
function labelTables(root) {
    root.querySelectorAll('table:not([data-no-stack])').forEach(table => {
        if (table.closest('.documents-preview-sheet') || table.querySelector(':scope > thead :is(input, select, button)')) return;
        const heads = [...table.querySelectorAll(':scope > thead > tr:last-child > th')].map(cell => cell.textContent.trim());
        if (!heads.length) return;
        table.classList.add('stack-table');
        table.querySelectorAll(':scope > tbody > tr').forEach(row => [...row.children].forEach((cell, index) => {
            if (cell.colSpan === 1) cell.dataset.label = heads[index] || '';
        }));
    });
}

// Put a "Filters" button in front of each [data-filters] block; it only shows on phones.
function addFilterToggles(root) {
    root.querySelectorAll('[data-filters]:not([data-filters-ready])').forEach(panel => {
        panel.dataset.filtersReady = 'true';
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'btn btn-sm btn-outline-secondary filters-toggle';
        button.innerHTML = '<i class="bi bi-funnel" aria-hidden="true"></i> Filters';
        button.setAttribute('aria-expanded', 'false');
        button.addEventListener('click', () => {
            button.setAttribute('aria-expanded', String(panel.classList.toggle('filters-open')));
        });
        panel.before(button);
    });
}

export function watchResponsive(root) {
    let queued = false;
    const run = () => {
        queued = false;
        labelTables(root);
        addFilterToggles(root);
    };
    new MutationObserver(() => {
        if (queued) return;
        queued = true;
        requestAnimationFrame(run);
    }).observe(root, { childList: true, subtree: true });
    run();
}
