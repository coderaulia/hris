// Office locations used for the geofence check.
import { state } from '../lib/store.js';
import { escapeHTML, debugError } from '../lib/utils.js';
import { openSidePanel } from '../lib/sidePanel.js';
import { validateFields } from '../lib/fieldErrors.js';
import { emptyRow } from '../lib/ui.js';
import * as notify from '../lib/notify.js';
import { fetchWorkSites, saveWorkSite } from './data/attendance.js';

export function sitesCardHtml() {
    return `
        <div class="card shadow-sm border-0 mt-3" id="att-sites-card">
            <div class="card-header bg-white border-bottom py-2 d-flex justify-content-between align-items-center">
                <h6 class="m-0 fw-bold"><i class="bi bi-geo me-1"></i>Office Locations</h6>
                <button type="button" class="btn btn-sm btn-outline-primary" data-site="add">Add location</button>
            </div>
            <div class="card-body p-0 table-responsive">
                <table class="table table-sm align-middle mb-0">
                    <thead class="table-light"><tr><th>Name</th><th>Coordinates</th><th class="text-end">Radius</th><th>Status</th><th class="text-end">Actions</th></tr></thead>
                    <tbody id="att-sites-body"></tbody>
                </table>
            </div>
        </div>`;
}

export function renderSites() {
    const body = document.getElementById('att-sites-body');
    if (!body) return;
    const sites = state.attendanceWorkSites || [];
    body.innerHTML = sites.length ? sites.map(site => `
        <tr>
            <td>${escapeHTML(site.name)}</td>
            <td class="small">${Number(site.latitude).toFixed(5)}, ${Number(site.longitude).toFixed(5)}</td>
            <td class="text-end">${escapeHTML(String(site.radius_m))} m</td>
            <td><span class="badge ${site.active ? 'bg-success' : 'bg-secondary'}">${site.active ? 'Active' : 'Off'}</span></td>
            <td class="text-end text-nowrap">
                <button type="button" class="btn btn-sm btn-outline-secondary" data-site="edit" data-id="${escapeHTML(site.id)}">Edit</button>
                <button type="button" class="btn btn-sm ${site.active ? 'btn-outline-danger' : 'btn-outline-primary'}" data-site="toggle" data-id="${escapeHTML(site.id)}">${site.active ? 'Deactivate' : 'Activate'}</button>
            </td>
        </tr>`).join('')
        : emptyRow(5, { icon: 'bi-geo', text: 'No office location yet. Punches are saved without a geofence check.' });
}

function fillCurrentPosition(body) {
    const note = body.querySelector('#site-geo-note');
    if (!('geolocation' in navigator)) {
        note.textContent = 'This device cannot share its location. Type the coordinates.';
        return;
    }
    note.textContent = 'Getting your location…';
    navigator.geolocation.getCurrentPosition(
        position => {
            const lat = body.querySelector('#site-lat');
            lat.value = position.coords.latitude.toFixed(6);
            body.querySelector('#site-lng').value = position.coords.longitude.toFixed(6);
            lat.dispatchEvent(new Event('input', { bubbles: true }));
            note.textContent = `Filled from this device, accurate to about ${Math.round(position.coords.accuracy)} m.`;
        },
        () => { note.textContent = 'Location is blocked. Allow it in the browser, or type the coordinates.'; },
        { enableHighAccuracy: true, timeout: 15000 }
    );
}

async function openSite(site) {
    const value = key => escapeHTML(String(site?.[key] ?? ''));
    const pending = openSidePanel({
        title: site ? `Edit ${site.name}` : 'Add office location',
        saveLabel: 'Save location',
        html: `
            <label class="form-label" for="site-name">Name</label>
            <input id="site-name" class="form-control mb-3" maxlength="120" value="${value('name')}" placeholder="Head office">
            <div class="row g-2">
                <div class="col-6"><label class="form-label" for="site-lat">Latitude</label>
                    <input id="site-lat" class="form-control" inputmode="decimal" value="${value('latitude')}" placeholder="-6.200000"></div>
                <div class="col-6"><label class="form-label" for="site-lng">Longitude</label>
                    <input id="site-lng" class="form-control" inputmode="decimal" value="${value('longitude')}" placeholder="106.816666"></div>
            </div>
            <button type="button" class="btn btn-sm btn-outline-secondary mt-2" id="site-here">Use my current location</button>
            <div class="form-text mb-3" id="site-geo-note" role="status"></div>
            <label class="form-label" for="site-radius">Radius in metres</label>
            <input id="site-radius" type="number" min="20" max="5000" class="form-control" value="${escapeHTML(String(site?.radius_m ?? 150))}">`,
        onSave: async (body, showError) => {
            const text = id => body.querySelector(id).value.trim();
            const name = text('#site-name');
            const latitude = Number(text('#site-lat'));
            const longitude = Number(text('#site-lng'));
            const radius = Number(text('#site-radius'));
            const valid = validateFields(body, [
                ['#site-name', !name, 'Name this location.'],
                ['#site-lat', !text('#site-lat') || !(Math.abs(latitude) <= 90), 'Enter a latitude between -90 and 90.'],
                ['#site-lng', !text('#site-lng') || !(Math.abs(longitude) <= 180), 'Enter a longitude between -180 and 180.'],
                ['#site-radius', !(radius >= 20 && radius <= 5000), 'Enter 20 to 5000 metres.'],
            ]);
            if (!valid) return false;
            try {
                await saveWorkSite({ id: site?.id, name, latitude, longitude, radius_m: radius, active: site?.active });
                return true;
            } catch (error) {
                debugError('[attendance] save site:', error);
                showError('The location was not saved. Check that you are allowed to manage locations.');
                return false;
            }
        },
    });
    document.getElementById('site-here')?.addEventListener('click', event => fillCurrentPosition(event.target.closest('.side-panel-body')));
    if (await pending) {
        renderSites();
        await notify.success('Location saved.');
    }
}

async function setActive(site, active) {
    await saveWorkSite({ ...site, active });
    renderSites();
}

export async function loadSites() {
    await fetchWorkSites();
    renderSites();
}

/** Handles clicks inside the locations card. Returns true when it did. */
export async function onSiteClick(target) {
    const button = target.closest('[data-site]');
    if (!button) return false;
    const site = (state.attendanceWorkSites || []).find(row => row.id === button.dataset.id);
    if (button.dataset.site === 'add') await openSite(null);
    else if (site && button.dataset.site === 'edit') await openSite(site);
    else if (site) {
        try {
            const active = !site.active;
            await setActive(site, active);
            await notify.undo(`${site.name} ${active ? 'activated' : 'deactivated'}.`, () => setActive(site, !active));
        } catch (error) {
            debugError('[attendance] toggle site:', error);
            await notify.error('The location did not change. Try again.');
        }
    }
    return true;
}
