import { supabase } from '../../supabase.js';

// Row level security hides reviewer identities, so most reads and every
// state change go through database functions.
export const reviewsSupabase = {
    async listCycles() {
        return await supabase.from('review_cycles').select('*').order('created_at', { ascending: false });
    },
    async listOverview() {
        return await supabase.rpc('review_overview');
    },
    async listMyTasks() {
        return await supabase.rpc('my_review_tasks');
    },
    async listMyAnswers(assignmentId) {
        return await supabase.from('review_answers').select('question_key, rating, comment').eq('assignment_id', assignmentId);
    },
    async listMyResults(employeeId) {
        return await supabase.from('review_participants')
            .select('id, cycle_id, released_at, acknowledged_at, review_cycles(name, period_start, period_end)')
            .eq('employee_id', employeeId)
            .not('released_at', 'is', null)
            .order('released_at', { ascending: false });
    },
    async listReviewers(participantId) {
        return await supabase.rpc('list_review_reviewers', { p_participant: participantId });
    },
    async listCandidates(participantId) {
        return await supabase.rpc('list_review_candidates', { p_participant: participantId });
    },
    async getResults(participantId) {
        return await supabase.rpc('get_review_results', { participant_id: participantId });
    },
    async createCycle(payload) {
        return await supabase.from('review_cycles').insert(payload).select('id').single();
    },
    async updateCycle(id, payload) {
        return await supabase.from('review_cycles').update(payload).eq('id', id).select('id').single();
    },
    async deleteCycle(id) {
        return await supabase.from('review_cycles').delete().eq('id', id).select('id');
    },
    async addParticipants(cycleId, employeeIds) {
        return await supabase.rpc('add_review_participants', { p_cycle: cycleId, p_employee_ids: employeeIds });
    },
    async removeParticipant(participantId) {
        return await supabase.from('review_participants').delete().eq('id', participantId).select('id');
    },
    async openCycle(id) {
        return await supabase.rpc('open_review_cycle', { p_cycle: id });
    },
    async closeCycle(id) {
        return await supabase.rpc('close_review_cycle', { p_cycle: id });
    },
    async releaseCycle(id) {
        return await supabase.rpc('release_review_cycle', { p_cycle: id });
    },
    async setReviewer(participantId, reviewerId, relationship, invite) {
        return await supabase.rpc('set_review_reviewer', {
            p_participant: participantId, p_reviewer: reviewerId, p_relationship: relationship, p_invite: invite,
        });
    },
    async saveReview(assignmentId, answers, submit) {
        return await supabase.rpc('save_review', { p_assignment: assignmentId, p_answers: answers, p_submit: submit });
    },
    async saveFinal(participantId, rating, summary) {
        return await supabase.rpc('save_review_final', { p_participant: participantId, p_rating: rating, p_summary: summary });
    },
    async acknowledge(participantId) {
        return await supabase.rpc('acknowledge_review', { p_participant: participantId });
    },
    async remind(cycleId) {
        return await supabase.rpc('remind_review_reviewers', { p_cycle: cycleId });
    },
};
