// Puts a validation message next to the field it is about.
export function clearFieldErrors(root) {
    if (!root) return;
    root.querySelectorAll('.field-error').forEach(el => el.remove());
    root.querySelectorAll('.is-invalid').forEach(el => {
        el.classList.remove('is-invalid');
        el.removeAttribute('aria-invalid');
        el.removeAttribute('aria-describedby');
    });
}

function addError(input, message) {
    const note = document.createElement('div');
    note.className = 'invalid-feedback field-error d-block';
    note.id = `${input.id || 'field'}-error`;
    note.textContent = message;
    input.classList.add('is-invalid');
    input.setAttribute('aria-invalid', 'true');
    input.setAttribute('aria-describedby', note.id);
    (input.closest('.input-group') || input).insertAdjacentElement('afterend', note);
    const clear = () => {
        note.remove();
        input.classList.remove('is-invalid');
        input.removeAttribute('aria-invalid');
        input.removeAttribute('aria-describedby');
    };
    input.addEventListener('input', clear, { once: true });
    input.addEventListener('change', clear, { once: true });
}

/**
 * @param {Element} root the form or panel
 * @param {Array<[string, boolean, string]>} checks [selector, isWrong, message]
 * @returns {boolean} true when everything passes
 */
export function validateFields(root, checks) {
    clearFieldErrors(root);
    let first = null;
    const seen = new Set();
    for (const [selector, isWrong, message] of checks) {
        const input = root?.querySelector(selector);
        if (!input || !isWrong || seen.has(input)) continue;
        seen.add(input);
        addError(input, message);
        first ||= input;
    }
    first?.focus();
    return !first;
}
