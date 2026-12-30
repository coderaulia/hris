// Sign by drawing, typing your name, or uploading an image. All end up as an image.
import { openSidePanel } from '../../lib/sidePanel.js';
import { escapeHTML, debugError } from '../../lib/utils.js';

const WIDTH = 600;
const HEIGHT = 200;
const INK = '#14211f';
const MAX_UPLOAD = 2 * 1024 * 1024;

const toBlob = canvas => new Promise((resolve, reject) =>
    canvas.toBlob(blob => (blob ? resolve(blob) : reject(new Error('Could not create the image'))), 'image/png'));

function setUpDrawing(canvas, markInk) {
    const context = canvas.getContext('2d');
    context.lineWidth = 3;
    context.lineCap = 'round';
    context.lineJoin = 'round';
    context.strokeStyle = INK;
    let drawing = false;
    const point = event => {
        const box = canvas.getBoundingClientRect();
        return [(event.clientX - box.left) * WIDTH / box.width, (event.clientY - box.top) * HEIGHT / box.height];
    };
    canvas.addEventListener('pointerdown', event => {
        drawing = true;
        canvas.setPointerCapture(event.pointerId);
        context.beginPath();
        context.moveTo(...point(event));
    });
    canvas.addEventListener('pointermove', event => {
        if (!drawing) return;
        context.lineTo(...point(event));
        context.stroke();
        markInk(true);
    });
    ['pointerup', 'pointercancel'].forEach(type => canvas.addEventListener(type, () => { drawing = false; }));
}

function writeName(canvas, name) {
    const context = canvas.getContext('2d');
    context.clearRect(0, 0, WIDTH, HEIGHT);
    let size = 76;
    do {
        context.font = `italic ${size}px "Segoe Script", "Snell Roundhand", "Brush Script MT", cursive`;
        size -= 4;
    } while (size > 20 && context.measureText(name).width > WIDTH - 40);
    context.fillStyle = INK;
    context.textBaseline = 'middle';
    context.textAlign = 'center';
    context.fillText(name, WIDTH / 2, HEIGHT / 2);
}

/**
 * @param {object} options
 * @param {string} options.documentName
 * @param {string} options.signerName
 * @param {(image: Blob, type: 'drawn'|'typed'|'uploaded') => Promise<void>} options.sign
 * @returns {Promise<boolean>} true when signed
 */
export function openSignaturePad({ documentName, signerName, sign }) {
    let method = 'drawn';
    let hasInk = false;
    const choice = (value, label) => `
        <input type="radio" class="btn-check" name="sig-method" id="sig-method-${value}" value="${value}" ${value === 'drawn' ? 'checked' : ''}>
        <label class="btn btn-outline-secondary" for="sig-method-${value}">${label}</label>`;

    const pending = openSidePanel({
        title: 'Sign document',
        saveLabel: 'Sign document',
        html: `
            <p class="mb-3">${escapeHTML(documentName)}</p>
            <div class="btn-group mb-3" role="group" aria-label="How to sign">
                ${choice('drawn', 'Draw')}${choice('typed', 'Type')}${choice('uploaded', 'Upload')}
            </div>
            <div data-method="drawn">
                <canvas id="sig-draw" class="signature-canvas" width="${WIDTH}" height="${HEIGHT}" role="img" aria-label="Draw your signature here"></canvas>
                <button type="button" class="btn btn-sm btn-outline-secondary mt-2" id="sig-clear">Clear</button>
            </div>
            <div data-method="typed" class="d-none">
                <label class="form-label" for="sig-name">Your full name</label>
                <input id="sig-name" class="form-control mb-2" maxlength="80" value="${escapeHTML(signerName)}">
                <canvas id="sig-typed" class="signature-canvas" width="${WIDTH}" height="${HEIGHT}" role="img" aria-label="Preview of the typed signature"></canvas>
            </div>
            <div data-method="uploaded" class="d-none">
                <label class="form-label" for="sig-file">Signature image (PNG or JPG, up to 2 MB)</label>
                <input type="file" id="sig-file" class="form-control" accept="image/png,image/jpeg">
            </div>`,
        onSave: async (body, showError) => {
            let image;
            if (method === 'uploaded') {
                image = body.querySelector('#sig-file').files?.[0];
                if (!image) return showError('Choose an image of your signature.') || false;
                if (image.size > MAX_UPLOAD) return showError('This image is over 2 MB. Choose a smaller one.') || false;
            } else if (method === 'typed') {
                if (!body.querySelector('#sig-name').value.trim()) return showError('Type your name.') || false;
                image = await toBlob(body.querySelector('#sig-typed'));
            } else {
                if (!hasInk) return showError('Draw your signature in the box first.') || false;
                image = await toBlob(body.querySelector('#sig-draw'));
            }
            try {
                await sign(image, method);
                return true;
            } catch (error) {
                debugError('[signatures] sign:', error);
                showError('Your signature was not saved. Try again.');
                return false;
            }
        },
    });

    const body = document.querySelector('.side-panel-body');
    const draw = body.querySelector('#sig-draw');
    const typed = body.querySelector('#sig-typed');
    const name = body.querySelector('#sig-name');
    const markInk = value => {
        hasInk = value;
        if (value) draw.dispatchEvent(new Event('change', { bubbles: true }));
    };
    setUpDrawing(draw, markInk);
    writeName(typed, name.value.trim());
    name.addEventListener('input', () => writeName(typed, name.value.trim()));
    body.querySelector('#sig-clear').addEventListener('click', () => {
        draw.getContext('2d').clearRect(0, 0, WIDTH, HEIGHT);
        markInk(false);
    });
    body.addEventListener('change', event => {
        if (event.target.name !== 'sig-method') return;
        method = event.target.value;
        body.querySelectorAll('[data-method]').forEach(part => part.classList.toggle('d-none', part.dataset.method !== method));
    });
    return pending;
}
