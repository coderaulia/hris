import { state, emit, debugError, isMissingRelationError, asArray } from './runtime.js';
import { backend } from '../../lib/backend.js';
import { logActivity } from './activity.js';

const CONTRACT_TYPES = ['PKWT', 'PKWTT', 'PKHL'];
const PKWT_MAX_YEARS = 5;
const DAY_MS = 86400000;

// Dates are handled as YYYY-MM-DD strings in UTC to avoid timezone shifts.
function toMs(date) {
    return Date.parse(`${date}T00:00:00Z`);
}

function addDays(date, days) {
    return new Date(toMs(date) + days * DAY_MS).toISOString().slice(0, 10);
}

function todayIso() {
    const now = new Date();
    return new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

// PP 35/2021: PKWT including renewals may not exceed 5 years.
// `contracts` = one employee's rows; `draft` is the contract being entered and
// `previousId` the one it follows. Returns true when the chain is too long.
function exceedsPkwtLimit(contracts, draft, previousId = draft?.renewed_from_id) {
    if (draft?.contract_type !== 'PKWT' || !draft.start_date || !draft.end_date) return false;
    const byId = new Map(contracts.map(c => [c.id, c]));
    const chain = [draft];
    const seen = new Set([draft.id]);
    let previous = byId.get(previousId);
    while (previous && !seen.has(previous.id)) {
        seen.add(previous.id);
        chain.push(previous);
        previous = byId.get(previous.renewed_from_id);
    }
    let firstStart = draft.start_date;
    let totalDays = 0;
    let nextStart = null;
    for (const c of chain) {
        if (c.contract_type !== 'PKWT' || !c.end_date) continue;
        // A renewal that overlaps its predecessor replaces the overlapping days.
        const end = nextStart && c.end_date >= nextStart ? addDays(nextStart, -1) : c.end_date;
        totalDays += Math.max(0, (toMs(end) - toMs(c.start_date)) / DAY_MS + 1);
        nextStart = c.start_date;
        if (c.start_date < firstStart) firstStart = c.start_date;
    }
    const limit = new Date(toMs(firstStart));
    limit.setUTCFullYear(limit.getUTCFullYear() + PKWT_MAX_YEARS);
    return toMs(firstStart) + totalDays * DAY_MS > limit.getTime();
}

async function fetchList(label, stateKey, request) {
    try {
        const { data, error } = await request();
        if (error) throw error;
        state[stateKey] = asArray(data);
    } catch (error) {
        state[stateKey] = [];
        if (!isMissingRelationError(error)) {
            debugError(`[contracts] ${label}:`, error);
            emit(`data:${stateKey}`, state[stateKey]);
            throw error;
        }
    }
    emit(`data:${stateKey}`, state[stateKey]);
    return state[stateKey];
}

function fetchContracts(filters = {}) {
    return fetchList('fetchContracts', 'employmentContracts', () => backend.contracts.listContracts(filters));
}

function fetchExpiringItems(filters = {}) {
    return fetchList('fetchExpiringItems', 'expiringItems', () => backend.contracts.listExpiringItems(filters));
}

// Fire-and-forget fallback for projects without pg_cron.
async function triggerExpiryReminders() {
    try {
        const { error } = await backend.contracts.generateExpiryReminders();
        if (error) throw error;
    } catch (error) {
        debugError('[contracts] generateExpiryReminders:', error);
    }
}

// Throws an Error whose message is safe to show to the user.
function userError(message) {
    const error = new Error(message);
    error.userFacing = true;
    return error;
}

function validateContract(input) {
    const row = {
        contract_type: String(input.contract_type || ''),
        contract_number: String(input.contract_number || '').trim(),
        start_date: String(input.start_date || ''),
        end_date: String(input.end_date || '') || null,
        notes: String(input.notes || '').trim().slice(0, 2000),
    };
    if (!CONTRACT_TYPES.includes(row.contract_type)) throw userError('Choose a contract type.');
    if (!row.contract_number || row.contract_number.length > 100) throw userError('Enter a contract number (up to 100 characters).');
    if (!row.start_date || isNaN(toMs(row.start_date))) throw userError('Enter a start date.');
    if (row.contract_type === 'PKWTT') row.end_date = null;
    if (row.contract_type === 'PKWT' && !row.end_date) throw userError('A PKWT contract needs an end date.');
    if (row.end_date && row.end_date < row.start_date) throw userError('The end date cannot be before the start date.');
    return row;
}

function friendly(error) {
    debugError('[contracts] write:', error);
    if (error?.code === '23505') return userError('This employee already has an active contract. Renew or end it first.');
    if (error?.code === '42501') return userError('You are not allowed to make this change. HR cannot edit their own contract.');
    return userError('Could not save the contract. Refresh and try again.');
}

async function write(action, request) {
    const { data, error } = await request();
    if (error) throw friendly(error);
    await logActivity({
        action,
        entityType: 'employment_contract',
        entityId: data?.id,
        details: { employee_id: data?.employee_id, contract_type: data?.contract_type },
    });
    return data;
}

async function createContract(employeeId, input) {
    if (!employeeId) throw userError('Choose an employee.');
    const row = { ...validateContract(input), employee_id: employeeId };
    return write('contract.create', () => backend.contracts.createContract(row));
}

async function updateContract(id, input) {
    const row = validateContract(input);
    return write('contract.update', () => backend.contracts.updateContract(id, row));
}

async function renewContract(previous, input) {
    const row = validateContract(input);
    if (row.start_date <= previous.start_date) throw userError('The new contract must start after the current one.');
    return write('contract.renew', () => backend.contracts.renewContract(previous.id, row));
}

async function endContract(contract, { endDate, notes }) {
    const patch = { status: 'ended', notes: String(notes || '').trim().slice(0, 2000) };
    if (contract.contract_type !== 'PKWTT') {
        if (!endDate || endDate < contract.start_date) throw userError('Enter an end date on or after the start date.');
        patch.end_date = endDate;
    }
    return write('contract.end', () => backend.contracts.updateContract(contract.id, patch, { onlyActive: true }));
}

export {
    CONTRACT_TYPES,
    addDays,
    todayIso,
    exceedsPkwtLimit,
    fetchContracts,
    fetchExpiringItems,
    triggerExpiryReminders,
    createContract,
    updateContract,
    renewContract,
    endContract,
};
