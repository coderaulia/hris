import {
    state,
    emit,
    generateUuid,
    isMissingRelationError,
    debugError,
} from './runtime.js';
import { backend } from '../../lib/backend.js';

async function fetchHrDocumentTemplates() {
    try {
        const { data, error } = await backend.documents.listTemplates();
        if (error) throw error;
        state.hrDocumentTemplates = data || [];
        emit('data:hrDocumentTemplates', state.hrDocumentTemplates);
        return state.hrDocumentTemplates;
    } catch (error) {
        debugError('Fetch HR document templates error:', error);
        return [];
    }
}

async function fetchHrDocumentReferenceOptions() {
    try {
        const { data, error } = await backend.documents.listOptions();
        if (error) throw error;
        state.hrDocumentReferenceOptions = data || [];
        emit('data:hrDocumentReferenceOptions', state.hrDocumentReferenceOptions);
        return state.hrDocumentReferenceOptions;
    } catch (error) {
        debugError('Fetch HR document reference options error:', error);
        return [];
    }
}

async function saveHrDocumentReferenceOption(groupKey, text) {
    const value = String(text || '').trim();
    if (!groupKey || !value) throw new Error('Nothing to save');
    const { data, error } = await backend.documents.saveOption({
        group_key: groupKey,
        option_key: generateUuid(),
        option_label: value.length > 60 ? `${value.slice(0, 57)}...` : value,
        option_value: value,
        sort_order: 100,
    });
    if (error) throw error;
    await fetchHrDocumentReferenceOptions();
    return data;
}

async function fetchHrPayrollRecords() {
    try {
        const { data, error } = await backend.documents.listPayrollRecords();
        if (error) throw error;
        state.hrPayrollRecords = data || [];
        emit('data:hrPayrollRecords', state.hrPayrollRecords);
        return state.hrPayrollRecords;
    } catch (error) {
        if (!isMissingRelationError(error)) {
            debugError('Fetch HR payroll records error:', error);
        }
        state.hrPayrollRecords = [];
        emit('data:hrPayrollRecords', state.hrPayrollRecords);
        return [];
    }
}

async function saveHrPayrollRecords(records = []) {
    const payloads = (Array.isArray(records) ? records : [])
        .map(record => {
            const payload = {
                employee_id: String(record?.employee_id || '').trim(),
                payroll_period: String(record?.payroll_period || '').trim(),
                payroll_cutoff_start: String(record?.payroll_cutoff_start || '').trim() || null,
                payroll_cutoff_end: String(record?.payroll_cutoff_end || '').trim() || null,
                grade_level: String(record?.grade_level || '').trim() || null,
                ptkp: String(record?.ptkp || '').trim() || null,
                npwp: String(record?.npwp || '').trim() || null,
                nik_number: String(record?.nik_number || '').trim() || null,
                job_position: String(record?.job_position || '').trim() || null,
                organization: String(record?.organization || '').trim() || null,
                basic_salary: Number(record?.basic_salary || 0),
                overtime: Number(record?.overtime || 0),
                commission: Number(record?.commission || 0),
                bonus: Number(record?.bonus || 0),
                pph21: Number(record?.pph21 || 0),
                bpjs_kes: Number(record?.bpjs_kes || 0),
                bpjs_tk: Number(record?.bpjs_tk || 0),
                other_deduction: Number(record?.other_deduction || 0),
                bpjs_kes_company: Number(record?.bpjs_kes_company || 0),
                bpjs_tk_company: Number(record?.bpjs_tk_company || 0),
                notes: String(record?.notes || '').trim() || null,
            };
            if (record?.id) payload.id = String(record.id);
            return payload;
        })
        .filter(record => record.employee_id && record.payroll_period);

    if (payloads.length === 0) return [];

    const { data, error } = await backend.documents.savePayrollRecords(payloads);
    if (error) throw error;

    const saved = Array.isArray(data) ? data : payloads;
    const nextRecords = [
        ...(Array.isArray(state.hrPayrollRecords) ? state.hrPayrollRecords : []),
    ];
    saved.forEach(record => {
        const index = nextRecords.findIndex(item =>
            String(item?.employee_id || '') === String(record?.employee_id || '') &&
            String(item?.payroll_period || '') === String(record?.payroll_period || '')
        );
        if (index >= 0) nextRecords[index] = record;
        else nextRecords.push(record);
    });

    state.hrPayrollRecords = nextRecords.sort((a, b) =>
        String(b?.payroll_period || '').localeCompare(String(a?.payroll_period || '')) ||
        String(a?.employee_id || '').localeCompare(String(b?.employee_id || ''))
    );
    emit('data:hrPayrollRecords', state.hrPayrollRecords);
    return saved;
}

async function fetchHrTemplateHistory(templateId) {
    const { data, error } = await backend.documents.listTemplateHistory(templateId);
    if (error) throw error;
    return data || [];
}

async function saveHrDocumentTemplate(template = {}) {
    const payload = {
        id: String(template?.id || generateUuid()),
        document_type: String(template?.document_type || '').trim(),
        locale: String(template?.locale || 'id-ID').trim() || 'id-ID',
        contract_type: String(template?.contract_type || '').trim() || null,
        template_name: String(template?.template_name || '').trim() || 'Untitled Template',
        template_status: String(template?.template_status || 'active').trim() || 'active',
        version_no: Math.max(1, Number(template?.version_no || 1)),
        header_json:
            template?.header_json && typeof template.header_json === 'object'
                ? template.header_json
                : {},
        body_json: Array.isArray(template?.body_json) ? template.body_json : [],
        body_markup: String(template?.body_markup || '').trim() || null,
        signature_config_json:
            template?.signature_config_json &&
            typeof template.signature_config_json === 'object'
                ? template.signature_config_json
                : {},
        field_schema_json:
            template?.field_schema_json && typeof template.field_schema_json === 'object'
                ? template.field_schema_json
                : {},
        is_default: Boolean(template?.is_default),
    };

    // A new template needs the next free version number for its type, and must
    // not take over as the default from one that already exists.
    if (!template?.id) {
        const siblings = (state.hrDocumentTemplates || []).filter(item =>
            item?.document_type === payload.document_type &&
            (item?.locale || 'id-ID') === payload.locale &&
            (item?.contract_type || null) === payload.contract_type);
        if (siblings.length) {
            payload.version_no = Math.max(...siblings.map(item => Number(item.version_no) || 1)) + 1;
            payload.is_default = false;
        }
    }

    try {
        const { data, error } = await backend.documents.saveTemplate(payload);
        if (error) throw error;

        const nextTemplates = [
            ...(Array.isArray(state.hrDocumentTemplates) ? state.hrDocumentTemplates : []).filter(
                item => String(item?.id || '') !== payload.id
            ),
            data,
        ].sort((a, b) =>
            String(b?.updated_at || '').localeCompare(String(a?.updated_at || ''))
        );

        state.hrDocumentTemplates = nextTemplates;
        emit('data:hrDocumentTemplates', state.hrDocumentTemplates);
        return data;
    } catch (error) {
        throw error;
    }
}

async function deleteHrDocumentTemplate(templateId) {
    const id = String(templateId || '').trim();
    if (!id) return;

    try {
        const { error } = await backend.documents.deleteTemplate(id);
        if (error) throw error;

        state.hrDocumentTemplates = (Array.isArray(state.hrDocumentTemplates)
            ? state.hrDocumentTemplates
            : []
        ).filter(item => String(item?.id || '') !== id);
        emit('data:hrDocumentTemplates', state.hrDocumentTemplates);
    } catch (error) {
        throw error;
    }
}

async function fetchHrDocumentArchive() {
    try {
        const { data, error } = await backend.documents.listArchive();
        if (error) throw error;
        state.hrDocumentArchive = data || [];
        emit('data:hrDocumentArchive', state.hrDocumentArchive);
        return state.hrDocumentArchive;
    } catch (error) {
        debugError('Fetch HR document archive error:', error);
        state.hrDocumentArchive = [];
        emit('data:hrDocumentArchive', state.hrDocumentArchive);
        return [];
    }
}

async function saveHrDocumentArchive(archiveData, pdfBlob) {
    const row = {
        id: generateUuid(),
        employee_id: String(archiveData.employee_id || '').trim(),
        document_type: String(archiveData.document_type || '').trim(),
        filename: String(archiveData.filename || '').trim(),
        generated_by: String(archiveData.generated_by || '').trim() || null,
        generated_at: archiveData.generated_at || new Date().toISOString(),
        metadata: archiveData.metadata || {},
    };

    const { data, error } = await backend.documents.storeArchive(row, pdfBlob);
    if (error) throw error;

    const saved = data || row;
    state.hrDocumentArchive = [saved, ...(Array.isArray(state.hrDocumentArchive) ? state.hrDocumentArchive : [])];
    emit('data:hrDocumentArchive', state.hrDocumentArchive);
    return saved;
}

async function deleteHrDocumentArchive(id) {
    const record = (Array.isArray(state.hrDocumentArchive) ? state.hrDocumentArchive : []).find(r => r.id === id);
    const { error } = await backend.documents.deleteArchive(id, record?.storage_path || null);
    if (error) throw error;

    state.hrDocumentArchive = (Array.isArray(state.hrDocumentArchive) ? state.hrDocumentArchive : []).filter(r => r.id !== id);
    emit('data:hrDocumentArchive', state.hrDocumentArchive);
}

async function getHrDocumentArchiveUrl(record) {
    if (!record?.storage_path) return null;
    const { data, error } = await backend.documents.getSignedUrl(record.storage_path);
    if (error) throw error;
    return data?.signedUrl || null;
}

export {
    fetchHrDocumentTemplates,
    fetchHrDocumentReferenceOptions,
    saveHrDocumentReferenceOption,
    fetchHrTemplateHistory,
    fetchHrPayrollRecords,
    saveHrPayrollRecords,
    saveHrDocumentTemplate,
    deleteHrDocumentTemplate,
    fetchHrDocumentArchive,
    saveHrDocumentArchive,
    deleteHrDocumentArchive,
    getHrDocumentArchiveUrl,
};
