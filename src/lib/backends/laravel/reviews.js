import { createUnavailableDomain } from './unavailable.js';

export const reviewsLaravel = createUnavailableDomain('Performance reviews', {
    reads: ['listCycles', 'listOverview', 'listMyTasks', 'listMyAnswers', 'listMyResults', 'listReviewers',
        'listCandidates', 'getResults'],
    writes: ['createCycle', 'updateCycle', 'deleteCycle', 'addParticipants', 'removeParticipant', 'openCycle',
        'closeCycle', 'releaseCycle', 'setReviewer', 'saveReview', 'saveFinal', 'acknowledge', 'remind'],
});
