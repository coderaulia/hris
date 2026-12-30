let swalPromise = null;

/** Theme classes for a dialog. A destructive action gets a red button. */
export function dialogClasses({ danger = false } = {}) {
    return {
        popup: 'app-dialog',
        actions: 'app-dialog-actions',
        confirmButton: `btn ${danger ? 'btn-danger' : 'btn-primary'}`,
        denyButton: 'btn btn-outline-danger',
        cancelButton: 'btn btn-outline-secondary',
    };
}

export async function getSwal() {
    if (!swalPromise) {
        swalPromise = Promise.all([
            import('sweetalert2'),
            import('sweetalert2/dist/sweetalert2.min.css'),
        ]).then(([mod]) => mod.default.mixin({
            buttonsStyling: false,
            heightAuto: false,
            customClass: dialogClasses(),
        }));
    }
    return swalPromise;
}
