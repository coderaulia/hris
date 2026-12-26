import { state, debugError, isMissingRelationError, asArray } from './runtime.js';
import { backend } from '../../lib/backend.js';
import { logActivity } from './activity.js';

const DEFAULT_QUESTIONS = [
    'Delivers quality work on time',
    'Takes ownership and follows through',
    'Communicates clearly and openly',
    'Collaborates and supports teammates',
    'Solves problems and adapts to change',
    'Grows their skills and helps others grow',
];

/** Error whose message is safe to show to the user. */
class ReviewError extends Error {}

// P0001 is RAISE EXCEPTION in our own functions, so its text is written for users.
function unwrap({ data, error }) {
    if (!error) return data;
    debugError('[reviews]', error);
    throw new ReviewError(error.code === 'P0001' ? error.message : 'The request could not be completed. Please try again.');
}

async function readList(promise) {
    const { data, error } = await promise;
    if (error) {
        if (isMissingRelationError(error)) return [];
        unwrap({ data, error });
    }
    return asArray(data);
}

const fetchCycles = () => readList(backend.reviews.listCycles());
const fetchOverview = () => readList(backend.reviews.listOverview());
const fetchMyTasks = () => readList(backend.reviews.listMyTasks());
const fetchMyAnswers = id => readList(backend.reviews.listMyAnswers(id));
const fetchReviewers = id => readList(backend.reviews.listReviewers(id));
const fetchCandidates = id => readList(backend.reviews.listCandidates(id));

async function fetchMyResults() {
    const id = String(state.currentUser?.id || '').trim();
    return id ? readList(backend.reviews.listMyResults(id)) : [];
}

async function fetchResults(participantId) {
    return unwrap(await backend.reviews.getResults(participantId));
}

function cyclePayload({ name, periodStart, periodEnd, dueDate, minResponses, questionText }) {
    const trimmed = String(name || '').trim();
    if (!trimmed || trimmed.length > 120) throw new ReviewError('Enter a cycle name (up to 120 characters).');
    if (!periodStart || !periodEnd || !dueDate) throw new ReviewError('Enter the period and due date.');
    if (periodEnd < periodStart) throw new ReviewError('The period end is before the start.');
    const min = Number(minResponses);
    if (!Number.isInteger(min) || min < 2 || min > 20) throw new ReviewError('Minimum anonymous responses must be 2 to 20.');
    const lines = String(questionText || '').split('\n').map(line => line.trim()).filter(Boolean);
    if (lines.length < 1 || lines.length > 20) throw new ReviewError('Enter 1 to 20 questions, one per line.');
    return {
        name: trimmed,
        period_start: periodStart,
        period_end: periodEnd,
        due_date: dueDate,
        min_responses: min,
        questions: lines.map((text, i) => ({ key: `q${i + 1}`, text })),
    };
}

async function saveCycle(cycleId, form) {
    const payload = cyclePayload(form);
    const row = unwrap(cycleId
        ? await backend.reviews.updateCycle(cycleId, payload)
        : await backend.reviews.createCycle(payload));
    await logActivity({ action: cycleId ? 'review_cycle.update' : 'review_cycle.create', entityType: 'review_cycle', entityId: row?.id, details: { name: payload.name } });
    return row?.id;
}

async function deleteCycle(id) {
    if (!asArray(unwrap(await backend.reviews.deleteCycle(id))).length) throw new ReviewError('Only a draft cycle can be deleted.');
    await logActivity({ action: 'review_cycle.delete', entityType: 'review_cycle', entityId: id });
}

async function addParticipants(cycleId, employeeIds) {
    if (!employeeIds.length) throw new ReviewError('Select at least one employee.');
    const count = unwrap(await backend.reviews.addParticipants(cycleId, employeeIds));
    await logActivity({ action: 'review_cycle.participants_add', entityType: 'review_cycle', entityId: cycleId, details: { count } });
    return count;
}

async function removeParticipant(participantId) {
    if (!asArray(unwrap(await backend.reviews.removeParticipant(participantId))).length) {
        throw new ReviewError('Participants can only be removed while the cycle is a draft.');
    }
}

async function changeCycleStatus(cycleId, action) {
    const method = { open: 'openCycle', close: 'closeCycle', release: 'releaseCycle' }[action];
    if (!method) throw new ReviewError('Unknown action.');
    unwrap(await backend.reviews[method](cycleId));
    await logActivity({ action: `review_cycle.${action}`, entityType: 'review_cycle', entityId: cycleId });
}

// Reviewer changes and submissions are not logged: the log would link reviewers to reviews.
async function setReviewer(participantId, reviewerId, relationship, invite) {
    if (!reviewerId) throw new ReviewError('Choose a person.');
    unwrap(await backend.reviews.setReviewer(participantId, reviewerId, relationship, invite));
}

async function saveReview(assignmentId, answers, submit) {
    if (submit && answers.some(a => a.rating === null)) throw new ReviewError('Rate every question before submitting.');
    unwrap(await backend.reviews.saveReview(assignmentId, answers, submit));
}

async function saveFinal(participantId, rating, summary) {
    const value = Number(rating);
    const text = String(summary || '').trim();
    if (!Number.isInteger(value) || value < 1 || value > 5) throw new ReviewError('Choose a final rating.');
    if (!text || text.length > 4000) throw new ReviewError('Write a summary (up to 4000 characters).');
    unwrap(await backend.reviews.saveFinal(participantId, value, text));
    await logActivity({ action: 'review.final_save', entityType: 'review_participant', entityId: participantId });
}

async function acknowledgeResult(participantId) {
    unwrap(await backend.reviews.acknowledge(participantId));
    await logActivity({ action: 'review.acknowledge', entityType: 'review_participant', entityId: participantId });
}

async function sendReminders(cycleId) {
    const count = unwrap(await backend.reviews.remind(cycleId));
    await logActivity({ action: 'review_cycle.remind', entityType: 'review_cycle', entityId: cycleId, details: { count } });
    return Number(count) || 0;
}

export {
    DEFAULT_QUESTIONS,
    ReviewError,
    fetchCycles,
    fetchOverview,
    fetchMyTasks,
    fetchMyAnswers,
    fetchMyResults,
    fetchReviewers,
    fetchCandidates,
    fetchResults,
    saveCycle,
    deleteCycle,
    addParticipants,
    removeParticipant,
    changeCycleStatus,
    setReviewer,
    saveReview,
    saveFinal,
    acknowledgeResult,
    sendReminders,
};
