import {
    state,
    emit,
    debugError,
    isMissingRelationError,
    generateUuid,
} from './runtime.js';
import { backend } from '../../lib/backend.js';

async function fetchManpowerPlans() {
    try {
        const { data, error } = await backend.manpower.listPlans();
        if (error) throw error;
        state.manpowerPlans = data || [];
        emit('data:manpowerPlans', state.manpowerPlans);
        return state.manpowerPlans;
    } catch (error) {
        if (!isMissingRelationError(error)) {
            debugError('Fetch manpower plans error:', error);
        }
        state.manpowerPlans = [];
        emit('data:manpowerPlans', state.manpowerPlans);
        return [];
    }
}

async function saveManpowerPlan(plan) {
    const { error } = await backend.manpower.savePlan(plan);
    if (error) throw error;
    return fetchManpowerPlans();
}

async function deleteManpowerPlan(id) {
    // We could add delete to backend, for now skip or use update status
    return fetchManpowerPlans();
}

async function fetchHeadcountRequests() {
    try {
        const { data, error } = await backend.manpower.listRequests();
        if (error) throw error;
        state.headcountRequests = data || [];
        emit('data:headcountRequests', state.headcountRequests);
        return state.headcountRequests;
    } catch (error) {
        if (!isMissingRelationError(error)) {
            debugError('Fetch headcount requests error:', error);
        }
        state.headcountRequests = [];
        emit('data:headcountRequests', state.headcountRequests);
        return [];
    }
}

async function fetchRecruitmentPipeline() {
    try {
        const { data, error } = await backend.manpower.listPipeline();
        if (error) throw error;
        state.recruitmentPipelineAvailable = true;
        state.recruitmentPipeline = data || [];
        emit('data:recruitmentPipeline', state.recruitmentPipeline);
        return state.recruitmentPipeline;
    } catch (error) {
        if (!isMissingRelationError(error)) {
            debugError('Fetch recruitment pipeline error:', error);
        } else {
            state.recruitmentPipelineAvailable = false;
        }
        state.recruitmentPipeline = [];
        emit('data:recruitmentPipeline', state.recruitmentPipeline);
        return [];
    }
}

async function saveHeadcountRequest(request) {
    const { id, ...fields } = request;
    const { error } = id
        ? await backend.manpower.updateRequest(id, fields)
        : await backend.manpower.saveRequest(fields);
    if (error) throw error;
    return fetchHeadcountRequests();
}

async function updateHeadcountRequestStatus(id, {
    approval_status,
    approved_by = null,
    approval_note = '',
} = {}) {
    const { error } = await backend.manpower.updateRequest(id, {
        approval_status,
        approved_by,
        approval_note,
    });
    if (error) throw error;
    return fetchHeadcountRequests();
}

async function saveRecruitmentCard(card) {
    const payload = {
        id: card?.id || generateUuid(),
        request_id: card?.request_id || null,
        candidate_name: card?.candidate_name || '',
        stage: card?.stage || 'requested',
        source: card?.source || '',
        owner_id: card?.owner_id || null,
        stage_updated_at: card?.stage_updated_at || new Date().toISOString(),
        offer_status: card?.offer_status || '',
        expected_start_date: card?.expected_start_date || null,
        notes: card?.notes || '',
    };

    const { error } = await backend.manpower.savePipeline(payload);
    if (error) throw error;

    await Promise.all([
        fetchRecruitmentPipeline(),
        fetchHeadcountRequests(),
    ]);
    return state.recruitmentPipeline;
}

async function updateRecruitmentStage(id, stage) {
    const { error } = await backend.manpower.updatePipeline(id, {
        stage,
        stage_updated_at: new Date().toISOString(),
    });
    if (error) throw error;

    await Promise.all([
        fetchRecruitmentPipeline(),
        fetchHeadcountRequests(),
    ]);
    return state.recruitmentPipeline;
}

async function deleteRecruitmentCard(id) {
    if (state.recruitmentPipelineAvailable === false) {
        throw new Error('Recruitment board is not available yet. Run migration 20260409_manpower_planning.sql first.');
    }

    const { error } = await backend.manpower.deletePipeline(id);
    if (error) throw error;

    await Promise.all([
        fetchRecruitmentPipeline(),
        fetchHeadcountRequests(),
    ]);
    return state.recruitmentPipeline;
}

export {
    fetchManpowerPlans,
    saveManpowerPlan,
    deleteManpowerPlan,
    fetchHeadcountRequests,
    fetchRecruitmentPipeline,
    saveHeadcountRequest,
    updateHeadcountRequestStatus,
    saveRecruitmentCard,
    updateRecruitmentStage,
    deleteRecruitmentCard,
};
