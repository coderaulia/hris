import { getSwal, dialogClasses } from './swal.js';
import { friendlyMessage } from './errors.js';

const defaults = {
    confirmButtonText: 'OK',
    allowOutsideClick: true,
    allowEscapeKey: true,
};

function fire(options = {}) {
    return getSwal().then(Swal => Swal.fire({ ...defaults, ...options }));
}

let toastPromise = null;

async function getToast() {
    if (!toastPromise) {
        toastPromise = getSwal().then(Swal => Swal.mixin({
            toast: true,
            position: 'top-end',
            showConfirmButton: false,
            timer: 2800,
            timerProgressBar: true,
            customClass: { popup: 'app-toast', confirmButton: 'btn btn-sm btn-outline-primary' },
        }));
    }
    return toastPromise;
}

const GENERIC_TITLES = new Set(['Success', 'Information', 'Warning', 'Error']);

async function showToast(icon, message, title, extra = {}) {
    const toast = await getToast();
    // A generic title adds nothing: the icon already says it.
    const content = GENERIC_TITLES.has(title) ? { title: message } : { title, text: message };
    return toast.fire({ icon, ...content, ...extra });
}

export async function success(message, title = 'Success') {
    showToast('success', message, title);
    return true;
}

export async function info(message, title = 'Information') {
    showToast('info', message, title);
    return true;
}

export async function warn(message, title = 'Warning') {
    showToast('warning', message, title, { timer: 4500 });
    return true;
}

export async function error(message, title = 'Error') {
    const plain = friendlyMessage(message);
    if (plain !== String(message)) console.warn('[notify] error shown as plain text:', message);
    showToast('error', plain, title, { timer: 5000 });
    return true;
}

/** A toast for a change that can be reversed. Only use it when undo really works. */
export async function undo(message, onUndo) {
    const toast = await getToast();
    toast.fire({ icon: 'success', title: message, showConfirmButton: true, confirmButtonText: 'Undo', timer: 6000 })
        .then(async result => {
            if (!result.isConfirmed) return;
            try {
                await onUndo();
            } catch (err) {
                console.error('[notify] undo failed:', err);
                error('Could not undo. Check the list and change it by hand.');
            }
        });
    return true;
}

const DESTRUCTIVE = /^(delete|remove|cancel|end|decline|reject)/i;

/**
 * Ask before acting. `options.title` names the thing ("Delete Raka's training
 * record?"), `message` says what happens, `confirmButtonText` is the verb.
 */
export async function confirm(message, options = {}) {
    const verb = options.confirmButtonText || 'Continue';
    const danger = options.danger ?? DESTRUCTIVE.test(verb);
    const result = await fire({
        icon: options.icon || (danger ? 'warning' : 'question'),
        title: options.title || 'Are you sure?',
        text: options.html ? undefined : message,
        html: options.html || undefined,
        ...(options.width ? { width: options.width } : {}),
        showCancelButton: true,
        confirmButtonText: verb,
        cancelButtonText: options.cancelButtonText || (/^cancel/i.test(verb) ? 'Keep it' : 'Cancel'),
        customClass: dialogClasses({ danger }),
        reverseButtons: true,
        focusCancel: true,
    });
    return result.isConfirmed;
}

export async function input(options = {}) {
    const result = await fire({
        title: options.title || 'Input Required',
        text: options.text || '',
        input: options.input || 'text',
        inputOptions: options.inputOptions,
        inputValue: options.inputValue ?? '',
        inputPlaceholder: options.inputPlaceholder || '',
        inputLabel: options.inputLabel || '',
        inputAttributes: options.inputAttributes || {},
        customClass: dialogClasses({ danger: Boolean(options.danger) }),
        reverseButtons: true,
        showCancelButton: true,
        confirmButtonText: options.confirmButtonText || 'Save',
        cancelButtonText: options.cancelButtonText || 'Cancel',
        showLoaderOnConfirm: Boolean(options.showLoaderOnConfirm),
        preConfirm: async value => {
            if (typeof options.validate === 'function') {
                const msg = options.validate(value);
                if (msg) {
                    const Swal = await getSwal();
                    Swal.showValidationMessage(msg);
                    return false;
                }
            }
            return value;
        },
    });

    if (!result.isConfirmed) return null;
    return result.value;
}

export async function showLoading(title = 'Please wait...', text = 'Processing request...') {
    const Swal = await getSwal();
    Swal.fire({
        title,
        text,
        allowOutsideClick: false,
        allowEscapeKey: false,
        showConfirmButton: false,
        didOpen: () => {
            Swal.showLoading();
        },
    });
}

export async function hideLoading() {
    const Swal = await getSwal();
    Swal.close();
}

export async function withLoading(task, title = 'Please wait...', text = 'Processing request...') {
    await showLoading(title, text);
    try {
        return await task();
    } finally {
        await hideLoading();
    }
}
