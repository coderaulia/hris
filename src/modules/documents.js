import { formatDateTime } from '../lib/format.js';
import { state } from "../lib/store.js";
import { escapeHTML, debugError } from "../lib/utils.js";
import * as notify from "../lib/notify.js";
import { logActivity } from "./data/activity.js";
import { saveEmployee } from "./data/employees.js";
import {
	deleteHrDocumentTemplate,
	fetchHrDocumentReferenceOptions,
	fetchHrDocumentTemplates,
	fetchHrPayrollRecords,
	saveHrDocumentTemplate,
	saveHrPayrollRecords,
	saveHrDocumentReferenceOption,
	fetchHrDocumentArchive,
	saveHrDocumentArchive,
	deleteHrDocumentArchive,
	getHrDocumentArchiveUrl,
} from "./data/hr-documents.js";
import {
	fetchSignatureRequests,
	createSignatureRequests,
	deleteSignatureRequest,
	getSignatureImageUrl,
} from "./data/signatures.js";
import { requestSignatureNotification } from "../lib/edge/notifications.js";
import { getSwal } from "../lib/swal.js";
import { previewPayrollImport } from "./payrollPreview.js";
import { openTemplateHistory } from "./templateHistory.js";

const TODAY_ISO = new Date().toISOString().slice(0, 10);
const CURRENT_PERIOD = TODAY_ISO.slice(0, 7);
const FALLBACK_CONTRACT_TYPES = ["PKWT", "PKWTT", "PKHL"];
const FALLBACK_WARNING_LEVELS = ["SP1", "SP2", "SP3"];
const PAYROLL_CSV_COLUMNS = [
	"employee_id",
	"payroll_period",
	"payroll_cutoff_start",
	"payroll_cutoff_end",
	"basic_salary",
	"overtime",
	"commission",
	"bonus",
	"pph21",
	"bpjs_kes",
	"bpjs_tk",
	"other_deduction",
	"bpjs_kes_company",
	"bpjs_tk_company",
	"ptkp",
	"npwp",
	"nik_number",
	"grade_level",
	"job_position",
	"organization",
	"notes",
];
const PAYROLL_AMOUNT_COLUMNS = [
	"basic_salary",
	"overtime",
	"commission",
	"bonus",
	"pph21",
	"bpjs_kes",
	"bpjs_tk",
	"other_deduction",
	"bpjs_kes_company",
	"bpjs_tk_company",
];
const TEMPLATE_VARIABLE_TOKENS = [
	"{{company_name}}",
	"{{employee_name}}",
	"{{employee_position}}",
	"{{department}}",
	"{{contract_type}}",
	"{{basic_salary}}",
	"{{salary_in_words}}",
	"{{signer_name}}",
	"{{signer_title}}",
];

const documentsDraft = {
	subjectMode: "employee",
	surfaceMode: "preview",
	templateDraftMode: false,
	employeeId: "",
	manualIdentity: {
		name: "",
		legal_name: "",
		position: "",
		department: "",
		place_of_birth: "",
		date_of_birth: "",
		address: "",
		nik_number: "",
		job_level: "",
	},
	signerId: "",
	signerRoleOverride: "",
	documentType: "",
	templateId: "",
	fields: {},
	payroll: {
		earnings: [],
		deductions: [],
		companyBenefits: [],
	},
};

const templateEditorDraft = {
	syncKey: "",
	sourceTemplateId: "",
	templateName: "",
	templateTitle: "",
	bodyText: "",
	dirty: false,
	saveState: "idle",
	statusText: "",
};

let templateCollectionsPromise = null;
let templateCollectionsLoaded = false;

function canAccessDocuments() {
	return ["superadmin", "hr"].includes(state.currentUser?.role);
}

function listEmployees() {
	return Object.values(state.db || {}).sort((a, b) =>
		String(a?.name || "").localeCompare(String(b?.name || "")),
	);
}

function normalizeNumber(value) {
	const num = Number(value);
	return Number.isFinite(num) ? num : 0;
}

function parsePayrollAmount(value) {
	const raw = String(value ?? "").trim();
	if (!raw) return 0;
	const normalized = raw.replace(/[^\d-]/g, "");
	if (!/\d/.test(normalized) || (normalized.match(/-/g) || []).length > 1) return Number.NaN;
	const num = Number(normalized);
	return Number.isFinite(num) ? num : Number.NaN;
}

function formatPlainNumber(value) {
	const num = Number(value);
	return Number.isFinite(num) ? String(num) : "0";
}

function formatCurrencyId(value) {
	const num = Number(value);
	if (!Number.isFinite(num)) return "IDR 0";
	return `IDR ${num.toLocaleString("id-ID")}`;
}

function formatPayslipAmount(value) {
	const num = Number(value);
	if (!Number.isFinite(num)) return "0";
	return num.toLocaleString("id-ID");
}

function formatDateLong(value) {
	if (!value) return "-";
	const date = new Date(value);
	if (Number.isNaN(date.getTime())) return escapeHTML(String(value));
	return date.toLocaleDateString("en-GB", {
		day: "2-digit",
		month: "long",
		year: "numeric",
	});
}

function formatMonthLabel(value) {
	if (!value) return "-";
	const [year, month] = String(value).split("-");
	if (!year || !month) return escapeHTML(String(value));
	const date = new Date(Number(year), Number(month) - 1, 1);
	if (Number.isNaN(date.getTime())) return escapeHTML(String(value));
	return date.toLocaleDateString("en-GB", { month: "long", year: "numeric" });
}

function formatDateShort(value) {
	if (!value) return "-";
	const date = new Date(value);
	if (Number.isNaN(date.getTime())) return escapeHTML(String(value));
	return date.toLocaleDateString("en-GB", {
		day: "2-digit",
		month: "short",
		year: "numeric",
	});
}

function formatMultiline(value) {
	return escapeHTML(String(value || "")).replace(/\n/g, "<br>");
}

function normalizeMultilineText(value) {
	return String(value || "")
		.replace(/\u00a0/g, " ")
		.replace(/\r/g, "")
		.replace(/\n{3,}/g, "\n\n")
		.trim();
}

function slugify(value, fallback = "manual-subject") {
	return (
		String(value || "")
			.trim()
			.toLowerCase()
			.replace(/[^a-z0-9]+/g, "-")
			.replace(/^-+|-+$/g, "") || fallback
	);
}

function normalizeCsvHeader(value) {
	return String(value || "")
		.trim()
		.toLowerCase()
		.replace(/[\s/.-]+/g, "_")
		.replace(/[^a-z0-9_]/g, "");
}

function parseCsvRows(text) {
	const rows = [];
	let row = [];
	let cell = "";
	let inQuotes = false;
	const raw = String(text || "");

	for (let i = 0; i < raw.length; i += 1) {
		const ch = raw[i];
		const next = raw[i + 1];
		if (ch === '"' && inQuotes && next === '"') {
			cell += '"';
			i += 1;
		} else if (ch === '"') {
			inQuotes = !inQuotes;
		} else if (ch === "," && !inQuotes) {
			row.push(cell);
			cell = "";
		} else if ((ch === "\n" || ch === "\r") && !inQuotes) {
			if (ch === "\r" && next === "\n") i += 1;
			row.push(cell);
			if (row.some((value) => String(value || "").trim())) rows.push(row);
			row = [];
			cell = "";
		} else {
			cell += ch;
		}
	}

	row.push(cell);
	if (row.some((value) => String(value || "").trim())) rows.push(row);
	if (rows.length === 0) return [];

	const headers = rows[0].map(normalizeCsvHeader);
	return rows.slice(1).map((values) => {
		const entry = {};
		headers.forEach((header, index) => {
			if (header) entry[header] = String(values[index] || "").trim();
		});
		return entry;
	});
}

function getCsvValue(row, aliases = []) {
	for (const alias of aliases) {
		const key = normalizeCsvHeader(alias);
		if (row[key] !== undefined) return row[key];
	}
	return "";
}

function normalizePayrollPeriod(value) {
	const raw = String(value || "").trim();
	if (/^\d{4}-\d{2}$/.test(raw)) return raw;
	const parsed = new Date(raw);
	if (!Number.isNaN(parsed.getTime())) {
		return `${parsed.getFullYear()}-${String(parsed.getMonth() + 1).padStart(2, "0")}`;
	}
	return raw;
}

function normalizePayrollDate(value) {
	const raw = String(value || "").trim();
	if (!raw) return "";
	if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
	const parsed = new Date(raw);
	return Number.isNaN(parsed.getTime()) ? raw : parsed.toISOString().slice(0, 10);
}

function isValidPayrollPeriod(value) {
	return /^\d{4}-(0[1-9]|1[0-2])$/.test(String(value || "").trim());
}

function isValidPayrollDate(value) {
	const raw = String(value || "").trim();
	return !raw || /^\d{4}-\d{2}-\d{2}$/.test(raw);
}

function payrollRecordFromCsvRow(row) {
	const value = (...aliases) => getCsvValue(row, aliases);
	const numberValue = (...aliases) => parsePayrollAmount(value(...aliases));
	return {
		employee_id: value("employee_id", "employee id", "id", "id_name", "id/name"),
		payroll_period: normalizePayrollPeriod(value("payroll_period", "period", "bulan", "month")),
		payroll_cutoff_start: normalizePayrollDate(
			value("payroll_cutoff_start", "cutoff_start", "payroll cutoff start"),
		),
		payroll_cutoff_end: normalizePayrollDate(
			value("payroll_cutoff_end", "cutoff_end", "payroll cutoff end"),
		),
		basic_salary: numberValue("basic_salary", "basic salary", "basic salary gross", "gaji pokok"),
		overtime: numberValue("overtime", "lembur"),
		commission: numberValue("commission", "komisi"),
		bonus: numberValue("bonus"),
		pph21: numberValue("pph21", "pph 21", "pph"),
		bpjs_kes: numberValue("bpjs_kes", "bpjs kes", "bpjs kesehatan"),
		bpjs_tk: numberValue("bpjs_tk", "bpjstk", "bpjs tk", "bpjs ketenagakerjaan"),
		other_deduction: numberValue(
			"other_deduction",
			"other additional deduction",
			"other deduction",
		),
		bpjs_kes_company: numberValue(
			"bpjs_kes_company",
			"bpjs kes company side",
			"bpjs kesehatan company",
		),
		bpjs_tk_company: numberValue(
			"bpjs_tk_company",
			"bpjstk company side",
			"bpjs tk company",
		),
		ptkp: value("ptkp"),
		npwp: value("npwp"),
		nik_number: value("nik_number", "nik"),
		grade_level: value("grade_level", "grade / level", "grade", "level"),
		job_position: value("job_position", "job position", "position"),
		organization: value("organization", "organisation", "department"),
		notes: value("notes", "note"),
	};
}

function validatePayrollRecord(record) {
	const errors = [];

	if (!String(record?.employee_id || "").trim()) {
		errors.push(`employee_id is required.`);
	}

	if (!String(record?.payroll_period || "").trim()) {
		errors.push(`payroll_period is required.`);
	} else if (!isValidPayrollPeriod(record.payroll_period)) {
		errors.push(`payroll_period must use YYYY-MM.`);
	}

	if (!isValidPayrollDate(record?.payroll_cutoff_start)) {
		errors.push(`payroll_cutoff_start must use YYYY-MM-DD.`);
	}

	if (!isValidPayrollDate(record?.payroll_cutoff_end)) {
		errors.push(`payroll_cutoff_end must use YYYY-MM-DD.`);
	}

	PAYROLL_AMOUNT_COLUMNS.forEach((key) => {
		if (!Number.isFinite(Number(record?.[key]))) {
			errors.push(`${key} must be numeric.`);
		}
	});

	return errors;
}

function parseValidityToDate(baseDate, validityPeriod) {
	const raw = String(validityPeriod || "").trim().toLowerCase();
	if (!raw) return "";

	const match = raw.match(/(\d+)\s*(day|days|bulan|month|months|minggu|week|weeks)/i);
	if (!match) return "";

	const qty = Number(match[1]);
	if (!Number.isFinite(qty) || qty <= 0) return "";

	const date = baseDate ? new Date(baseDate) : new Date();
	if (Number.isNaN(date.getTime())) return "";

	const unit = match[2].toLowerCase();
	if (unit.startsWith("day")) {
		date.setDate(date.getDate() + qty);
	} else if (unit.startsWith("week") || unit.startsWith("minggu")) {
		date.setDate(date.getDate() + qty * 7);
	} else {
		date.setMonth(date.getMonth() + qty);
	}

	return Number.isNaN(date.getTime()) ? "" : date.toISOString().slice(0, 10);
}

function getReferenceOptions(groupKey, fallback = []) {
	const items = Array.isArray(state.hrDocumentReferenceOptions)
		? state.hrDocumentReferenceOptions
				.filter(
					(item) =>
						String(item?.group_key || "") === String(groupKey || "") &&
						item?.is_active !== false,
				)
				.sort((a, b) => Number(a?.sort_order || 0) - Number(b?.sort_order || 0))
		: [];

	if (items.length > 0) {
		return items.map((item) => ({
			value: String(item?.option_value || item?.option_key || ""),
			label: String(item?.option_label || item?.option_value || item?.option_key || ""),
		}));
	}

	return fallback.map((value) => ({ value, label: value }));
}

function getContractTypeOptions() {
	return getReferenceOptions("contract_type", FALLBACK_CONTRACT_TYPES);
}

function getWarningLevelOptions() {
	return getReferenceOptions("sp_level", FALLBACK_WARNING_LEVELS);
}

function getSelectedSigner() {
	const selected = state.db?.[documentsDraft.signerId];
	if (selected) return selected;
	if (state.currentUser?.id && state.db?.[state.currentUser.id]) {
		return state.db[state.currentUser.id];
	}
	return null;
}

function getSelectedSubject() {
	if (documentsDraft.subjectMode === "manual") {
		const manualName = String(documentsDraft.manualIdentity.name || "").trim();
		if (!manualName) return null;
		return {
			id: `manual-${slugify(manualName)}`,
			name: manualName,
			legal_name:
				String(documentsDraft.manualIdentity.legal_name || "").trim() || manualName,
			position: String(documentsDraft.manualIdentity.position || "").trim(),
			department: String(documentsDraft.manualIdentity.department || "").trim(),
			place_of_birth: String(documentsDraft.manualIdentity.place_of_birth || "").trim(),
			date_of_birth: String(documentsDraft.manualIdentity.date_of_birth || "").trim(),
			address: String(documentsDraft.manualIdentity.address || "").trim(),
			nik_number: String(documentsDraft.manualIdentity.nik_number || "").trim(),
			job_level: String(documentsDraft.manualIdentity.job_level || "").trim(),
		};
	}

	return state.db?.[documentsDraft.employeeId] || null;
}

function getPayrollRecord(employeeId = documentsDraft.employeeId, period = documentsDraft.fields.period) {
	const targetEmployeeId = String(employeeId || "").trim();
	const targetPeriod = String(period || "").trim();
	if (!targetEmployeeId || !targetPeriod) return null;
	return (
		(Array.isArray(state.hrPayrollRecords) ? state.hrPayrollRecords : []).find(
			(record) =>
				String(record?.employee_id || "") === targetEmployeeId &&
				String(record?.payroll_period || "") === targetPeriod,
		) || null
	);
}

function payrollRowsFromRecord(record = {}) {
	return {
		earnings: [
			{ name: "Lembur", amount: formatPlainNumber(record.overtime) },
			{ name: "Commission", amount: formatPlainNumber(record.commission) },
			{ name: "Bonus", amount: formatPlainNumber(record.bonus) },
		],
		deductions: [
			{ name: "PPh21", amount: formatPlainNumber(record.pph21) },
			{ name: "BPJS Kes", amount: formatPlainNumber(record.bpjs_kes) },
			{ name: "BPJSTK", amount: formatPlainNumber(record.bpjs_tk) },
			{
				name: "Other additional deduction",
				amount: formatPlainNumber(record.other_deduction),
			},
		],
		companyBenefits: [
			{
				name: "BPJS Kes company side",
				amount: formatPlainNumber(record.bpjs_kes_company),
			},
			{
				name: "BPJSTK company side",
				amount: formatPlainNumber(record.bpjs_tk_company),
			},
		],
	};
}

function applyPayrollRecord(record = getPayrollRecord()) {
	if (!record) return false;
	const subject = getSelectedSubject() || {};
	documentsDraft.fields = {
		...documentsDraft.fields,
		period: String(record.payroll_period || documentsDraft.fields.period || CURRENT_PERIOD),
		payroll_cutoff_start: String(record.payroll_cutoff_start || ""),
		payroll_cutoff_end: String(record.payroll_cutoff_end || ""),
		basic_salary: formatPlainNumber(record.basic_salary),
		grade_level: String(record.grade_level || subject.job_level || ""),
		ptkp: String(record.ptkp || ""),
		npwp: String(record.npwp || ""),
		nik_number: String(record.nik_number || subject.nik_number || ""),
		job_position: String(record.job_position || subject.position || ""),
		organization: String(record.organization || subject.department || ""),
	};
	documentsDraft.payroll = payrollRowsFromRecord(record);
	return true;
}

function hydratePayslipDefaultsFromSubject() {
	if (documentsDraft.documentType !== "payslip") return;
	const subject = getSelectedSubject() || {};
	if (!documentsDraft.fields.period) documentsDraft.fields.period = CURRENT_PERIOD;
	if (!documentsDraft.fields.pay_date) documentsDraft.fields.pay_date = TODAY_ISO;
	if (!documentsDraft.fields.job_position) {
		documentsDraft.fields.job_position = String(subject.position || "");
	}
	if (!documentsDraft.fields.organization) {
		documentsDraft.fields.organization = String(subject.department || "");
	}
	if (!documentsDraft.fields.grade_level) {
		documentsDraft.fields.grade_level = String(subject.job_level || "");
	}
	if (!documentsDraft.fields.nik_number) {
		documentsDraft.fields.nik_number = String(subject.nik_number || "");
	}
}

function getDocumentConfig(type = documentsDraft.documentType) {
	const contractTypeOptions = getContractTypeOptions();
	const warningLevelOptions = getWarningLevelOptions();
	const byType = {
		offer_letter: {
			label: "Offer Letter",
			description:
				"Manual candidate offer with contract type, benefits, and dual-sign preview.",
			defaultSubjectMode: "manual",
			allowedSubjectModes: ["manual"],
			fields: () => {
				const contractType = String(documentsDraft.fields.contract_type || "");
				return [
					{
						key: "nomor_surat",
						label: "Nomor Surat",
						type: "text",
						required: true,
						placeholder: "e.g. 001/HR/IV/2026",
					},
					{
						key: "letter_date",
						label: "Letter Date",
						type: "date",
						required: true,
						defaultValue: TODAY_ISO,
					},
					{
						key: "start_date",
						label: "Start Date",
						type: "date",
						required: true,
					},
					{
						key: "contract_type",
						label: "Type of Contract",
						type: "select",
						required: true,
						options: contractTypeOptions,
					},
					{
						key: "basic_salary",
						label: "Basic Salary (IDR)",
						type: "number",
						required: true,
						placeholder: "e.g. 8500000",
					},
					{
						key: "benefits",
						label: "Benefits",
						type: "textarea",
						required: false,
						placeholder: "List benefits, one per line.",
					},
					...(contractType === "PKWTT"
						? [
								{
									key: "probation_duration",
									label: "Probation Duration",
									type: "text",
									required: true,
									placeholder: "e.g. 3 months",
								},
						  ]
						: []),
					...(contractType && contractType !== "PKWTT"
						? [
								{
									key: "contract_duration",
									label: "Contract Duration",
									type: "text",
									required: true,
									placeholder: "e.g. 12 months",
								},
						  ]
						: []),
				];
			},
		},
		employment_contract: {
			label: "Employment Contract",
			description:
				"Contract setup with subject source, signer override, and contract-type-aware fields.",
			defaultSubjectMode: "employee",
			allowedSubjectModes: ["employee", "manual"],
			fields: () => {
				const contractType = String(documentsDraft.fields.contract_type || "");
				return [
					{
						key: "contract_number",
						label: "Contract Number",
						type: "text",
						required: true,
						placeholder: "e.g. PKWT/HR/2026/001",
					},
					{
						key: "letter_date",
						label: "Contract Date",
						type: "date",
						required: true,
						defaultValue: TODAY_ISO,
					},
					{
						key: "contract_start_date",
						label: "Contract Start Date",
						type: "date",
						required: true,
					},
					{
						key: "contract_type",
						label: "Type of Contract",
						type: "select",
						required: true,
						options: contractTypeOptions,
					},
					{
						key: "work_location",
						label: "Work Location",
						type: "text",
						required: true,
						placeholder: "e.g. Jakarta HQ",
					},
					{
						key: "job_description",
						label: "Job Description",
						type: "textarea",
						required: false,
						placeholder: "Summarize responsibilities and expected scope.",
					},
					{
						key: "basic_salary",
						label: "Basic Salary (IDR)",
						type: "number",
						required: true,
						placeholder: "e.g. 8500000",
					},
					...(contractType === "PKWTT"
						? [
								{
									key: "probation_duration",
									label: "Probation Duration",
									type: "text",
									required: true,
									placeholder: "e.g. 3 months",
								},
						  ]
						: []),
					...(contractType && contractType !== "PKWTT"
						? [
								{
									key: "contract_duration",
									label: "Contract Duration",
									type: "text",
									required: true,
									placeholder: "e.g. 12 months",
								},
						  ]
						: []),
				];
			},
		},
		payslip: {
			label: "Payslip",
			description:
				"Employee payslip with dynamic named earnings and deduction rows.",
			defaultSubjectMode: "employee",
			allowedSubjectModes: ["employee"],
			fields: () => [
				{
					key: "period",
					label: "Payroll Period",
					type: "month",
					required: true,
					defaultValue: CURRENT_PERIOD,
				},
				{
					key: "pay_date",
					label: "Pay Date",
					type: "date",
					required: true,
					defaultValue: TODAY_ISO,
				},
				{
					key: "payroll_cutoff_start",
					label: "Cutoff Start",
					type: "date",
					required: false,
				},
				{
					key: "payroll_cutoff_end",
					label: "Cutoff End",
					type: "date",
					required: false,
				},
				{
					key: "grade_level",
					label: "Grade / Level",
					type: "text",
					required: false,
					placeholder: "e.g. Lead/D1",
				},
				{
					key: "ptkp",
					label: "PTKP",
					type: "text",
					required: false,
					placeholder: "e.g. TK/0",
				},
				{
					key: "npwp",
					label: "NPWP",
					type: "text",
					required: false,
				},
				{
					key: "nik_number",
					label: "NIK",
					type: "text",
					required: false,
				},
				{
					key: "job_position",
					label: "Job Position",
					type: "text",
					required: false,
				},
				{
					key: "organization",
					label: "Organization",
					type: "text",
					required: false,
				},
				{
					key: "basic_salary",
					label: "Basic Salary (IDR)",
					type: "number",
					required: true,
					placeholder: "e.g. 8500000",
				},
			],
		},
		warning_letter: {
			label: "Warning Letter (SP)",
			description:
				"Formal disciplinary notice with issuer selection and offense outcome detail.",
			defaultSubjectMode: "employee",
			allowedSubjectModes: ["employee"],
			fields: () => [
				{
					key: "letter_date",
					label: "Letter Date",
					type: "date",
					required: true,
					defaultValue: TODAY_ISO,
				},
				{
					key: "warning_level",
					label: "Warning Level",
					type: "select",
					required: true,
					options: warningLevelOptions,
				},
				{
					key: "offense_details",
					label: "Offense Details",
					type: "textarea",
					required: true,
					placeholder: "Describe incident chronology and related policy breach.",
				},
				{
					key: "offense_impact",
					label: "Outcome to Company",
					type: "textarea",
					required: false,
					placeholder: "Describe the impact or outcome of the offense.",
				},
				{
					key: "validity_period",
					label: "Validity Period",
					type: "text",
					required: true,
					placeholder: "e.g. 6 months",
				},
				{
					key: "corrective_actions",
					label: "Corrective Actions",
					type: "textarea",
					required: false,
					placeholder: "Expected improvement or corrective commitments.",
				},
			],
		},
		termination_letter: {
			label: "Termination Letter",
			description:
				"Termination setup with reason, legal/company references, and sanction text.",
			defaultSubjectMode: "employee",
			allowedSubjectModes: ["employee"],
			fields: () => [
				{
					key: "letter_date",
					label: "Letter Date",
					type: "date",
					required: true,
					defaultValue: TODAY_ISO,
				},
				{
					key: "last_working_day",
					label: "Last Working Day",
					type: "date",
					required: true,
				},
				{
					key: "termination_reason",
					label: "Reason",
					type: "textarea",
					required: true,
					placeholder: "Provide termination rationale clearly.",
				},
				{
					key: "legal_basis",
					label: "Legal Basis",
					type: "text",
					referenceGroup: "termination_legal_basis",
					required: false,
					placeholder: "e.g. UU Ketenagakerjaan / internal regulation",
				},
				{
					key: "company_policy_basis",
					label: "Company Policy Basis",
					type: "text",
					required: false,
					placeholder: "Reference internal policy / regulation.",
				},
				{
					key: "outcome_summary",
					label: "Outcome from Reason",
					type: "textarea",
					required: false,
					placeholder: "Describe the resulting impact.",
				},
				{
					key: "sanction_text",
					label: "Sanction / Punishment",
					type: "textarea",
					referenceGroup: "termination_sanction",
					required: false,
					placeholder: "Describe sanction or punishment notes.",
				},
				{
					key: "severance_details",
					label: "Severance Details",
					type: "textarea",
					required: false,
					placeholder: "Settlement and compensation notes.",
				},
			],
		},
	};

	return byType[type] || null;
}

function defaultSubjectModeForType(type) {
	const config = getDocumentConfig(type);
	return config?.defaultSubjectMode || "employee";
}

function isSubjectModeAllowed(type, mode) {
	const config = getDocumentConfig(type);
	return Boolean(config?.allowedSubjectModes?.includes(mode));
}

function getFilteredTemplates(type = documentsDraft.documentType) {
	const selectedContractType = String(documentsDraft.fields.contract_type || "");
	return Array.isArray(state.hrDocumentTemplates)
		? state.hrDocumentTemplates.filter((item) => {
				if (String(item?.document_type || "") !== String(type || "")) return false;
				if (!selectedContractType) return true;
				if (type !== "employment_contract") return true;
				return String(item?.contract_type || "") === selectedContractType;
		  })
		: [];
}

function templateBodyBlocksToText(blocks = []) {
	return (Array.isArray(blocks) ? blocks : [])
		.map((block) => String(block?.text || "").trim())
		.filter(Boolean)
		.join("\n\n");
}

// A line of its own that starts a new page in the PDF.
const PAGE_BREAK = "[page break]";

function templateTextToBodyBlocks(text) {
	return String(text || "")
		.split(/\r?\n\s*\r?\n|\r?\n/g)
		.map((line) => String(line || "").trim())
		.filter(Boolean)
		.map((line) => /^(\[page break\]|-{3,})$/i.test(line)
			? { type: "page_break", text: PAGE_BREAK }
			: { type: "paragraph", text: line });
}

function buildLocalTemplateRecord(config, type, fields, selected = null) {
	const contractType =
		type === "employment_contract"
			? String(documentsDraft.fields.contract_type || "").trim() || null
			: null;
	return {
		id: String(selected?.id || ""),
		document_type: String(type || ""),
		locale: String(selected?.locale || "id-ID"),
		contract_type: selected?.contract_type ?? contractType,
		template_name: String(selected?.template_name || config.label),
		template_status: String(selected?.template_status || "draft"),
		version_no: Number(selected?.version_no || 1),
		header_json: {
			title: String(selected?.header_json?.title || config.label),
			...(selected?.header_json || {}),
		},
		body_json: Array.isArray(selected?.body_json) ? selected.body_json : [],
		body_markup: String(selected?.body_markup || ""),
		signature_config_json:
			selected?.signature_config_json && typeof selected.signature_config_json === "object"
				? selected.signature_config_json
				: {},
		field_schema_json:
			selected?.field_schema_json && typeof selected.field_schema_json === "object"
				? selected.field_schema_json
				: { fields: fields.map(({ key, label, type: fieldType, required }) => ({ key, label, type: fieldType, required })) },
		is_default: Boolean(selected?.is_default),
	};
}

function buildTemplateEditorKey(type = documentsDraft.documentType, templateId = documentsDraft.templateId) {
	return [
		String(type || ""),
		String(templateId || "default"),
		String(documentsDraft.fields.contract_type || ""),
	].join("::");
}

function resolveTemplateBase(type = documentsDraft.documentType) {
	const config = getDocumentConfig(type);
	if (!config) return null;

	const fields = typeof config.fields === "function" ? config.fields() : config.fields || [];

	const candidates = getFilteredTemplates(type);
	const selected =
		candidates.find((item) => String(item?.id || "") === String(documentsDraft.templateId || "")) ||
		candidates.find((item) => item?.is_default) ||
		candidates[0] ||
		null;

	return {
		config,
		fields,
		record: buildLocalTemplateRecord(config, type, fields, selected),
		selected,
	};
}

function syncTemplateEditorWithSelection(force = false) {
	const resolved = resolveTemplateBase();
	if (!resolved) {
		templateEditorDraft.syncKey = "";
		templateEditorDraft.sourceTemplateId = "";
		templateEditorDraft.templateName = "";
		templateEditorDraft.templateTitle = "";
		templateEditorDraft.bodyText = "";
		templateEditorDraft.dirty = false;
		templateEditorDraft.saveState = "idle";
		templateEditorDraft.statusText = "";
		return;
	}

	const nextKey = buildTemplateEditorKey(documentsDraft.documentType, resolved.record.id);
	if (!force && templateEditorDraft.syncKey === nextKey) return;

	templateEditorDraft.syncKey = nextKey;
	templateEditorDraft.sourceTemplateId = String(resolved.record.id || "");
	templateEditorDraft.templateName = String(
		resolved.record.template_name || resolved.config.label || "Template",
	);
	templateEditorDraft.templateTitle = String(
		resolved.record.header_json?.title || resolved.config.label || "",
	);
	templateEditorDraft.bodyText = templateBodyBlocksToText(resolved.record.body_json);
	templateEditorDraft.dirty = false;
	templateEditorDraft.saveState = "idle";
	templateEditorDraft.statusText = resolved.record.id
		? "Template loaded. Edit the content below to update preview and export."
		: "Editing the local default layout. Save to create a reusable database template.";
}

function buildEditedTemplateRecord(type = documentsDraft.documentType) {
	const resolved = resolveTemplateBase(type);
	if (!resolved) return null;

	const record = {
		...resolved.record,
		id: String(templateEditorDraft.sourceTemplateId || ""),
		template_name: String(templateEditorDraft.templateName || resolved.config.label).trim() || resolved.config.label,
		header_json: {
			...(resolved.record.header_json || {}),
			title:
				String(templateEditorDraft.templateTitle || "").trim() ||
				String(resolved.record.header_json?.title || resolved.config.label || ""),
		},
		body_json: templateTextToBodyBlocks(templateEditorDraft.bodyText),
		body_markup: String(templateEditorDraft.bodyText || "").trim(),
		field_schema_json:
			resolved.record.field_schema_json && typeof resolved.record.field_schema_json === "object"
				? resolved.record.field_schema_json
				: {
						fields: resolved.fields.map(({ key, label, type: fieldType, required }) => ({
							key,
							label,
							type: fieldType,
							required,
						})),
				  },
	};

	return {
		...record,
		contract_type:
			type === "employment_contract"
				? String(documentsDraft.fields.contract_type || "").trim() || null
				: record.contract_type || null,
	};
}

function getTemplate(type = documentsDraft.documentType) {
	const resolved = resolveTemplateBase(type);
	if (!resolved) return null;

	const editedRecord = buildEditedTemplateRecord(type);
	const record = editedRecord || resolved.record;
	const title = String(record?.header_json?.title || resolved.config.label || "");

	return {
		id: record?.id || "",
		label: String(record?.template_name || resolved.config.label),
		displayTitle: title || String(record?.template_name || resolved.config.label),
		description: resolved.config.description,
		header: record?.header_json || {},
		record,
		...resolved.config,
		fields: resolved.fields,
	};
}

function resetPayrollRows() {
	documentsDraft.payroll = {
		earnings: [
			{ name: "Lembur", amount: "0" },
			{ name: "Commission", amount: "0" },
			{ name: "Bonus", amount: "0" },
		],
		deductions: [
			{ name: "PPh21", amount: "0" },
			{ name: "BPJS Kes", amount: "0" },
			{ name: "BPJSTK", amount: "0" },
			{ name: "Other additional deduction", amount: "0" },
		],
		companyBenefits: [
			{ name: "BPJS Kes company side", amount: "0" },
			{ name: "BPJSTK company side", amount: "0" },
		],
	};
}

function ensureTemplateDefaults() {
	const template = getTemplate();
	if (!template) return;
	template.fields.forEach((field) => {
		if (documentsDraft.fields[field.key] !== undefined) return;
		if (field.defaultValue === undefined) return;
		documentsDraft.fields[field.key] = String(field.defaultValue);
	});
	hydratePayslipDefaultsFromSubject();
	if (documentsDraft.documentType === "payslip") {
		applyPayrollRecord();
	}

	if (!documentsDraft.signerId) {
		const fallbackSigner = getSelectedSigner();
		if (fallbackSigner?.id) documentsDraft.signerId = String(fallbackSigner.id);
		else if (state.currentUser?.id) documentsDraft.signerId = String(state.currentUser.id);
	}

	const templates = getFilteredTemplates(documentsDraft.documentType);
	if (!documentsDraft.templateId && templates.length > 0) {
		if (documentsDraft.templateDraftMode) {
			syncTemplateEditorWithSelection();
			return;
		}
		const preferred = templates.find((item) => item?.is_default) || templates[0];
		documentsDraft.templateId = String(preferred?.id || "");
	}

	syncTemplateEditorWithSelection();
}

function getMissingRequiredFields() {
	const template = getTemplate();
	const subject = getSelectedSubject();
	if (!template) return [];

	const missing = [];
	if (!subject) {
		missing.push({
			key: documentsDraft.subjectMode === "manual" ? "manual_identity" : "employeeId",
			label:
				documentsDraft.subjectMode === "manual"
					? "Candidate / manual subject"
					: "Employee",
		});
	}

	template.fields.forEach((field) => {
		if (!field.required) return;
		const value = String(documentsDraft.fields?.[field.key] || "").trim();
		if (!value) missing.push(field);
	});

	if (!documentsDraft.signerId && !getSelectedSigner()) {
		missing.push({ key: "signer", label: "Company signer" });
	}

	if (documentsDraft.documentType === "payslip") {
		const invalidEarnings = documentsDraft.payroll.earnings.some(
			(row) => !String(row?.name || "").trim() || !String(row?.amount || "").trim(),
		);
		const invalidDeductions = documentsDraft.payroll.deductions.some(
			(row) => !String(row?.name || "").trim() || !String(row?.amount || "").trim(),
		);
		if (invalidEarnings) {
			missing.push({ key: "earnings_rows", label: "Allowance / earning rows" });
		}
		if (invalidDeductions) {
			missing.push({ key: "deduction_rows", label: "Deduction rows" });
		}
	}

	return missing;
}

function isDraftReady() {
	return Boolean(getTemplate() && getMissingRequiredFields().length === 0);
}

function renderEmployeeOptions() {
	const employeeSelect = document.getElementById("doc-employee-select");
	if (!employeeSelect) return;

	const employees = listEmployees();
	if (documentsDraft.employeeId && !state.db?.[documentsDraft.employeeId]) {
		documentsDraft.employeeId = "";
	}

	employeeSelect.innerHTML = [
		'<option value="">-- Select Employee --</option>',
		...employees.map((employee) => {
			const id = String(employee?.id || "");
			const name = String(employee?.name || id);
			const position = String(employee?.position || "-");
			const department = String(employee?.department || "-");
			const selected = documentsDraft.employeeId === id ? "selected" : "";
			return `<option value="${escapeHTML(id)}" ${selected}>${escapeHTML(name)} - ${escapeHTML(position)} - ${escapeHTML(department)}</option>`;
		}),
	].join("");
}

function renderSignerOptions() {
	const signerSelect = document.getElementById("doc-signer-select");
	if (!signerSelect) return;

	const employees = listEmployees();
	signerSelect.innerHTML = [
		'<option value="">-- Select Signer --</option>',
		...employees.map((employee) => {
			const id = String(employee?.id || "");
			const name = String(employee?.name || id);
			const position = String(employee?.position || "-");
			const selected = documentsDraft.signerId === id ? "selected" : "";
			return `<option value="${escapeHTML(id)}" ${selected}>${escapeHTML(name)} - ${escapeHTML(position)}</option>`;
		}),
	].join("");
}

function renderDocumentTypeOptions() {
	const typeSelect = document.getElementById("doc-type-select");
	if (!typeSelect) return;

	typeSelect.innerHTML = [
		'<option value="">-- Select Document Type --</option>',
		...["offer_letter", "employment_contract", "payslip", "warning_letter", "termination_letter"].map(
			(type) => {
				const config = getDocumentConfig(type);
				const selected = documentsDraft.documentType === type ? "selected" : "";
				return `<option value="${escapeHTML(type)}" ${selected}>${escapeHTML(config?.label || type)}</option>`;
			},
		),
	].join("");
}

function renderSubjectModeOptions() {
	const select = document.getElementById("doc-subject-mode");
	if (!select) return;
	const config = getDocumentConfig();
	if (!config) {
		select.innerHTML = '<option value="employee">Employee Database</option>';
		select.disabled = true;
		return;
	}

	select.disabled = false;
	select.innerHTML = (config.allowedSubjectModes || ["employee"])
		.map((mode) => {
			const label = mode === "manual" ? "Manual Entry" : "Employee Database";
			const selected = documentsDraft.subjectMode === mode ? "selected" : "";
			return `<option value="${escapeHTML(mode)}" ${selected}>${escapeHTML(label)}</option>`;
		})
		.join("");
}

function renderTemplateOptions() {
	const select = document.getElementById("doc-template-select");
	if (!select) return;

	const templates = getFilteredTemplates();
	if (!documentsDraft.documentType) {
		select.disabled = true;
		select.innerHTML = '<option value="">-- Select Template --</option>';
		return;
	}

	if (!documentsDraft.templateId && templates.length > 0 && !documentsDraft.templateDraftMode) {
		const preferred = templates.find((item) => item?.is_default) || templates[0];
		documentsDraft.templateId = String(preferred?.id || "");
	}

	select.disabled = false;
	select.innerHTML = [
		`<option value="">${documentsDraft.templateDraftMode ? "-- Unsaved Draft --" : "-- Select Template --"}</option>`,
		...templates.map((template) => {
			const value = String(template?.id || "");
			const label = String(template?.template_name || template?.document_type || "Template");
			const suffix = template?.contract_type ? ` (${template.contract_type})` : "";
			const selected = documentsDraft.templateId === value ? "selected" : "";
			return `<option value="${escapeHTML(value)}" ${selected}>${escapeHTML(`${label}${suffix}`)}</option>`;
		}),
	].join("");
}

function renderTemplateHint() {
	const hintEl = document.getElementById("doc-template-hint");
	if (!hintEl) return;
	const template = getTemplate();
	if (!template) {
		hintEl.innerHTML = "Choose a document type to load template details.";
		return;
	}

	if (documentsDraft.templateDraftMode) {
		hintEl.innerHTML = `<span class="fw-semibold">Unsaved draft:</span> edit on the A4 canvas, then save it as a reusable template.`;
		return;
	}

	const templateLabel = template.id ? template.label : `${template.label} (default layout)`;
	hintEl.innerHTML = `<span class="fw-semibold">${escapeHTML(templateLabel)}:</span> ${escapeHTML(template.description)}`;
}

async function ensureHrDocumentCollectionsLoaded() {
	if (templateCollectionsLoaded) return;
	if (templateCollectionsPromise) return templateCollectionsPromise;

	templateCollectionsPromise = Promise.allSettled([
		fetchHrDocumentTemplates(),
		fetchHrDocumentReferenceOptions(),
		fetchHrPayrollRecords(),
		fetchHrDocumentArchive(),
	]).finally(() => {
		templateCollectionsLoaded = true;
		templateCollectionsPromise = null;
		ensureTemplateDefaults();
		if (canAccessDocuments()) {
			rerenderDocumentWorkspace();
			renderDocumentArchive(state.hrDocumentArchive);
		}
	});

	return templateCollectionsPromise;
}

function refreshTemplateEditorStatus() {
	const statusEl = document.getElementById("doc-template-editor-status");
	if (statusEl) {
		statusEl.className = `small ${
			templateEditorDraft.saveState === "error" ? "text-danger" : "text-muted"
		}`;
		statusEl.textContent = templateEditorDraft.statusText || "";
	}

	const metaNodes = document.querySelectorAll(".documents-template-meta-state");
	metaNodes.forEach((node) => {
		node.textContent = templateEditorDraft.dirty ? "Unsaved changes" : "Synced";
	});
}

function startTemplateDraft(mode = "new") {
	const currentTemplate = getTemplate();
	const fallbackName = currentTemplate?.label || getDocumentConfig()?.label || "Template";
	const fallbackTitle =
		currentTemplate?.displayTitle || currentTemplate?.label || getDocumentConfig()?.label || "Template";
	const currentBodyText =
		mode === "blank" ? "" : normalizeMultilineText(templateEditorDraft.bodyText || "");

	documentsDraft.templateDraftMode = true;
	documentsDraft.templateId = "";
	documentsDraft.surfaceMode = "edit";
	templateEditorDraft.sourceTemplateId = "";
	templateEditorDraft.syncKey = buildTemplateEditorKey(documentsDraft.documentType, "draft");
	templateEditorDraft.templateName =
		mode === "duplicate" ? `${fallbackName} Copy` : `${fallbackName} Draft`;
	templateEditorDraft.templateTitle = fallbackTitle;
	templateEditorDraft.bodyText = currentBodyText;
	templateEditorDraft.dirty = true;
	templateEditorDraft.saveState = "idle";
	templateEditorDraft.statusText =
		mode === "duplicate"
			? "Duplicated into a new draft. Save to create another reusable template."
			: "New template draft ready. Edit on the A4 canvas, then save it.";
}

function clearTemplateDraftMode() {
	documentsDraft.templateDraftMode = false;
}

async function showTemplateHistory() {
	const saved = resolveTemplateBase()?.selected;
	if (!saved?.id) return;
	const restored = await openTemplateHistory({
		template: saved,
		toText: templateBodyBlocksToText,
		restore: async (version) => {
			await saveHrDocumentTemplate({
				...saved,
				template_name: version.template_name,
				header_json: version.header_json,
				body_json: version.body_json,
				body_markup: version.body_markup,
			});
			clearTemplateDraftMode();
			syncTemplateEditorWithSelection(true);
			rerenderDocumentWorkspace();
			await logActivity({
				action: "document_template.restore",
				entityType: "hr_document_template",
				entityId: saved.id,
				details: { version_id: version.id, replaced_at: version.replaced_at },
			});
		},
	});
	if (restored) await notify.success("Earlier version restored.");
}

function renderTemplateEditor() {
	const editor = document.getElementById("doc-template-editor");
	if (!editor) return;

	const template = getTemplate();
	if (!template) {
		editor.innerHTML =
			'<div class="small text-muted">Choose a document type to start editing the template body.</div>';
		return;
	}

	const helperText = TEMPLATE_VARIABLE_TOKENS.map((token) => `<code>${escapeHTML(token)}</code>`).join(" ");
	const sourceLabel = documentsDraft.templateDraftMode
		? "Unsaved draft"
		: template.id
			? "Database template"
			: "Default local layout";
	const saveLabel =
		documentsDraft.templateDraftMode || !template.id ? "Save as Template" : "Save Changes";
	const deleteDisabled = !template.id || documentsDraft.templateDraftMode ? "disabled" : "";
	const duplicateDisabled = !documentsDraft.documentType ? "disabled" : "";

	editor.innerHTML = `
		<div class="documents-template-editor vstack gap-3">
			<div class="documents-template-meta">
				<div>
					<div class="small fw-bold text-muted text-uppercase">Template Source</div>
					<div class="small">${escapeHTML(sourceLabel)}</div>
				</div>
				<div class="small text-muted documents-template-meta-state">${escapeHTML(templateEditorDraft.dirty ? "Unsaved changes" : "Synced")}</div>
			</div>
			<div>
				<label class="form-label small fw-bold text-muted">Template Name</label>
				<input id="doc-template-name-input" type="text" class="form-control" value="${escapeHTML(templateEditorDraft.templateName || "")}" placeholder="e.g. Offer Letter Bahasa Indonesia">
			</div>
			<div>
				<label class="form-label small fw-bold text-muted">Document Title</label>
				<input id="doc-template-title-input" type="text" class="form-control" value="${escapeHTML(templateEditorDraft.templateTitle || "")}" placeholder="e.g. Surat Penawaran Kerja">
			</div>
			<div>
				<label class="form-label small fw-bold text-muted">Body Editing Surface</label>
				<div class="small text-muted">
					Use the A4 editor on the right side for long-form body content. Placeholders supported: ${helperText}
				</div>
			</div>
			<div class="documents-template-actions">
				<button id="doc-template-new-btn" type="button" class="btn btn-outline-secondary btn-sm" ${duplicateDisabled}>New Draft</button>
				<button id="doc-template-duplicate-btn" type="button" class="btn btn-outline-secondary btn-sm" ${duplicateDisabled}>Duplicate</button>
				<button id="doc-template-history-btn" type="button" class="btn btn-outline-secondary btn-sm" ${deleteDisabled}>History</button>
				<button id="doc-template-delete-btn" type="button" class="btn btn-outline-danger btn-sm" ${deleteDisabled}>Delete</button>
			</div>
			<div class="d-flex gap-2 justify-content-end">
				<button id="doc-template-reset-btn" type="button" class="btn btn-outline-secondary btn-sm">Reset Template</button>
				<button id="doc-template-save-btn" type="button" class="btn btn-outline-primary btn-sm">${escapeHTML(saveLabel)}</button>
			</div>
			<div id="doc-template-editor-status" class="small ${templateEditorDraft.saveState === "error" ? "text-danger" : "text-muted"}">${escapeHTML(templateEditorDraft.statusText || "")}</div>
		</div>
	`;

	const templateNameInput = document.getElementById("doc-template-name-input");
	if (templateNameInput) {
		templateNameInput.addEventListener("input", (event) => {
			templateEditorDraft.templateName = String(event.currentTarget?.value || "");
			templateEditorDraft.dirty = true;
			templateEditorDraft.saveState = "idle";
			templateEditorDraft.statusText = "Unsaved changes in template editor.";
			renderTemplateHint();
			refreshTemplateEditorStatus();
			renderPreview();
		});
	}

	const templateTitleInput = document.getElementById("doc-template-title-input");
	if (templateTitleInput) {
		templateTitleInput.addEventListener("input", (event) => {
			templateEditorDraft.templateTitle = String(event.currentTarget?.value || "");
			templateEditorDraft.dirty = true;
			templateEditorDraft.saveState = "idle";
			templateEditorDraft.statusText = "Unsaved changes in template editor.";
			refreshTemplateEditorStatus();
			renderPreview();
		});
	}

	const templateResetBtn = document.getElementById("doc-template-reset-btn");
	if (templateResetBtn) {
		templateResetBtn.addEventListener("click", () => {
			clearTemplateDraftMode();
			syncTemplateEditorWithSelection(true);
			renderTemplateHint();
			renderTemplateEditor();
			renderPreview();
		});
	}

	const templateNewBtn = document.getElementById("doc-template-new-btn");
	if (templateNewBtn) {
		templateNewBtn.addEventListener("click", () => {
			startTemplateDraft("blank");
			rerenderDocumentWorkspace();
		});
	}

	const templateDuplicateBtn = document.getElementById("doc-template-duplicate-btn");
	if (templateDuplicateBtn) {
		templateDuplicateBtn.addEventListener("click", () => {
			startTemplateDraft("duplicate");
			rerenderDocumentWorkspace();
		});
	}

	const templateSaveBtn = document.getElementById("doc-template-save-btn");
	if (templateSaveBtn) {
		templateSaveBtn.addEventListener("click", async () => {
			if (templateEditorDraft.saveState === "saving") return;
			const editedRecord = buildEditedTemplateRecord();
			if (!editedRecord) return;

			templateEditorDraft.saveState = "saving";
			templateEditorDraft.statusText = "Saving template...";
			renderTemplateEditor();

			try {
				const savedTemplate = await saveHrDocumentTemplate({
					...editedRecord,
					template_status: "active",
				});
				clearTemplateDraftMode();
				documentsDraft.templateId = String(savedTemplate?.id || "");
				syncTemplateEditorWithSelection(true);
				templateEditorDraft.saveState = "success";
				templateEditorDraft.statusText = "Template saved and ready for reuse.";
				rerenderDocumentWorkspace();
				await logActivity({
					action: "document_template.save",
					entityType: "hr_document_template",
					entityId: savedTemplate?.id || "",
					details: {
						document_type: String(savedTemplate?.document_type || documentsDraft.documentType || ""),
						template_name: String(savedTemplate?.template_name || ""),
						contract_type: String(savedTemplate?.contract_type || ""),
					},
				});
				await notify.success("Document template saved successfully.", "Template Saved");
			} catch (error) {
				templateEditorDraft.saveState = "error";
				templateEditorDraft.statusText =
					error?.message || "Template could not be saved in the current environment.";
				renderTemplateEditor();
				await notify.error(
					`Failed to save template: ${error?.message || String(error)}`,
					"Template Save Failed",
				);
			}
		});
	}

	const templateHistoryBtn = document.getElementById("doc-template-history-btn");
	if (templateHistoryBtn) {
		templateHistoryBtn.addEventListener("click", () => showTemplateHistory());
	}

	const templateDeleteBtn = document.getElementById("doc-template-delete-btn");
	if (templateDeleteBtn) {
		templateDeleteBtn.addEventListener("click", async () => {
			if (!template.id || documentsDraft.templateDraftMode) return;
			const confirmed = await notify.confirm(
				"Documents already generated keep their content. This cannot be undone.",
				{
					title: `Delete the template "${template.label}"?`,
					confirmButtonText: "Delete template",
				},
			);
			if (!confirmed) return;

			try {
				await deleteHrDocumentTemplate(template.id);
				clearTemplateDraftMode();
				documentsDraft.templateId = "";
				syncTemplateEditorWithSelection(true);
				rerenderDocumentWorkspace();
				await logActivity({
					action: "document_template.delete",
					entityType: "hr_document_template",
					entityId: template.id,
					details: {
						document_type: documentsDraft.documentType,
						template_name: template.label,
					},
				});
				await notify.success("Template deleted.", "Template Deleted");
			} catch (error) {
				await notify.error(
					`Failed to delete template: ${error?.message || String(error)}`,
					"Template Delete Failed",
				);
			}
		});
	}
}

function renderSurfaceModeControls() {
	const previewBtn = document.getElementById("doc-surface-preview-btn");
	const editBtn = document.getElementById("doc-surface-edit-btn");
	if (previewBtn) {
		previewBtn.classList.toggle("active", documentsDraft.surfaceMode !== "edit");
	}
	if (editBtn) {
		editBtn.classList.toggle("active", documentsDraft.surfaceMode === "edit");
	}
}

function renderTemplateCanvasBody() {
	const blocks = templateTextToBodyBlocks(templateEditorDraft.bodyText);
	if (blocks.length === 0) return "";
	return blocks
		.map((block) => block.type === "page_break"
			? `<p class="documents-page-break">${PAGE_BREAK}</p>`
			: `<p>${escapeHTML(String(block?.text || ""))}</p>`)
		.join("");
}

function insertPageBreak(editor) {
	const marker = document.createElement("p");
	marker.className = "documents-page-break";
	marker.textContent = PAGE_BREAK;
	let line = window.getSelection()?.anchorNode;
	while (line && line.parentNode !== editor) line = line.parentNode;
	if (line && editor.contains(line)) line.after(marker);
	else editor.append(marker);
	editor.dispatchEvent(new Event("input", { bubbles: true }));
}

function renderSubjectSourceSection() {
	const employeeWrap = document.getElementById("doc-employee-wrap");
	const manualWrap = document.getElementById("doc-manual-identity-wrap");
	if (!employeeWrap || !manualWrap) return;

	const manualMode = documentsDraft.subjectMode === "manual";
	employeeWrap.classList.toggle("d-none", manualMode);
	manualWrap.classList.toggle("d-none", !manualMode);

	manualWrap.innerHTML = manualMode
		? `
			<div class="vstack gap-3">
				<div>
					<label class="form-label small fw-bold text-muted">Candidate / Employee Name</label>
					<input id="doc-manual-name" type="text" class="form-control" value="${escapeHTML(documentsDraft.manualIdentity.name || "")}" placeholder="e.g. Andi Saputra">
				</div>
				<div>
					<label class="form-label small fw-bold text-muted">Legal Name</label>
					<input id="doc-manual-legal-name" type="text" class="form-control" value="${escapeHTML(documentsDraft.manualIdentity.legal_name || "")}" placeholder="Optional if different from display name">
				</div>
				<div class="row g-3">
					<div class="col-md-6">
						<label class="form-label small fw-bold text-muted">Title / Position</label>
						<input id="doc-manual-position" type="text" class="form-control" value="${escapeHTML(documentsDraft.manualIdentity.position || "")}" placeholder="e.g. Backend Engineer">
					</div>
					<div class="col-md-6">
						<label class="form-label small fw-bold text-muted">Department</label>
						<input id="doc-manual-department" type="text" class="form-control" value="${escapeHTML(documentsDraft.manualIdentity.department || "")}" placeholder="e.g. Engineering">
					</div>
					<div class="col-md-6">
						<label class="form-label small fw-bold text-muted">Place of Birth</label>
						<input id="doc-manual-place-of-birth" type="text" class="form-control" value="${escapeHTML(documentsDraft.manualIdentity.place_of_birth || "")}" placeholder="e.g. Jakarta">
					</div>
					<div class="col-md-6">
						<label class="form-label small fw-bold text-muted">Date of Birth</label>
						<input id="doc-manual-date-of-birth" type="date" class="form-control" value="${escapeHTML(documentsDraft.manualIdentity.date_of_birth || "")}">
					</div>
					<div class="col-md-6">
						<label class="form-label small fw-bold text-muted">NIK Number</label>
						<input id="doc-manual-nik-number" type="text" class="form-control" value="${escapeHTML(documentsDraft.manualIdentity.nik_number || "")}" placeholder="16-digit national ID">
					</div>
					<div class="col-md-6">
						<label class="form-label small fw-bold text-muted">Job Level</label>
						<input id="doc-manual-job-level" type="text" class="form-control" value="${escapeHTML(documentsDraft.manualIdentity.job_level || "")}" placeholder="e.g. Staff / Senior Staff">
					</div>
				</div>
				<div>
					<label class="form-label small fw-bold text-muted">Address</label>
					<textarea id="doc-manual-address" class="form-control" rows="2" placeholder="Full address">${escapeHTML(documentsDraft.manualIdentity.address || "")}</textarea>
				</div>
			</div>
		`
		: "";

	const fields = [
		["doc-manual-name", "name"],
		["doc-manual-legal-name", "legal_name"],
		["doc-manual-position", "position"],
		["doc-manual-department", "department"],
		["doc-manual-place-of-birth", "place_of_birth"],
		["doc-manual-date-of-birth", "date_of_birth"],
		["doc-manual-nik-number", "nik_number"],
		["doc-manual-job-level", "job_level"],
		["doc-manual-address", "address"],
	];

	fields.forEach(([id, key]) => {
		const el = document.getElementById(id);
		if (!el) return;
		el.addEventListener("input", (event) => {
			documentsDraft.manualIdentity[key] = String(event.currentTarget?.value || "");
			renderPreview();
			refreshValidationState();
		});
	});
}

function renderSignerSummary() {
	const target = document.getElementById("doc-signer-summary");
	if (!target) return;
	const signer = getSelectedSigner();
	const overrideTitle = String(documentsDraft.signerRoleOverride || "").trim();
	if (!signer) {
		target.innerHTML = '<div class="small text-muted">Choose the company-side signer for this document.</div>';
		return;
	}

	const title = overrideTitle || signer.position || signer.role || "-";
	const hasImage = signer.signature_image_url ? "Digital signature image available" : "No signature image uploaded yet";
	target.innerHTML = `
		<div class="small">
			<div class="fw-semibold">${escapeHTML(String(signer.name || signer.id || "Signer"))}</div>
			<div class="text-muted">${escapeHTML(String(title || "-"))}</div>
			<div class="text-muted">${escapeHTML(hasImage)}</div>
		</div>
	`;
}

// Saved wording for a field, from hr_document_reference_options.
function renderReferencePicker(field) {
	if (!field.referenceGroup) return "";
	const options = getReferenceOptions(field.referenceGroup)
		.map((option) => `<option value="${escapeHTML(option.value)}">${escapeHTML(option.label)}</option>`)
		.join("");
	const key = escapeHTML(field.key);
	return `
		<div class="d-flex gap-2 mb-1">
			<select class="form-select form-select-sm" data-doc-reference="${key}" aria-label="Saved wording for ${escapeHTML(field.label)}">
				<option value="">${options ? "Use saved wording…" : "No saved wording yet"}</option>
				${options}
			</select>
			<button type="button" class="btn btn-sm btn-outline-secondary text-nowrap" data-doc-reference-save="${key}">Save wording</button>
		</div>`;
}

function bindReferencePickers(container, fields) {
	const fieldFor = (key) => fields.find((field) => field.key === key);
	const inputFor = (key) => container.querySelector(`[data-doc-field="${key}"]`);

	container.querySelectorAll("[data-doc-reference]").forEach((select) => {
		select.addEventListener("change", () => {
			const input = inputFor(select.dataset.docReference);
			if (!input || !select.value) return;
			// Long text collects several clauses; a one-line field takes one.
			input.value = input.tagName === "TEXTAREA" && input.value.trim()
				? `${input.value.trim()}\n${select.value}`
				: select.value;
			input.dispatchEvent(new Event("input", { bubbles: true }));
			select.value = "";
		});
	});

	container.querySelectorAll("[data-doc-reference-save]").forEach((button) => {
		button.addEventListener("click", async () => {
			const field = fieldFor(button.dataset.docReferenceSave);
			const text = String(inputFor(button.dataset.docReferenceSave)?.value || "").trim();
			if (!field || !text) {
				await notify.warn("Write the wording in the field first, then save it.");
				return;
			}
			try {
				await saveHrDocumentReferenceOption(field.referenceGroup, text);
				renderDynamicFields();
				await notify.success("Wording saved. It is now in the list.");
			} catch (error) {
				debugError("[documents] save wording:", error);
				await notify.error("The wording was not saved. Try again.");
			}
		});
	});
}

function renderFieldControl(field) {
	const value = String(documentsDraft.fields?.[field.key] || "");
	const requiredLabel = field.required ? '<span class="text-danger ms-1">*</span>' : "";
	const inputClass = "form-control";

	if (field.type === "textarea") {
		return `
			<div>
				<label class="form-label small fw-bold text-muted">${escapeHTML(field.label)}${requiredLabel}</label>
				${renderReferencePicker(field)}
				<textarea
					class="${inputClass}"
					rows="3"
					data-doc-field="${escapeHTML(field.key)}"
					placeholder="${escapeHTML(field.placeholder || "")}">${escapeHTML(value)}</textarea>
			</div>
		`;
	}

	if (field.type === "select") {
		const options = [
			'<option value="">-- Select --</option>',
			...(field.options || []).map((option) => {
				const optionValue = String(option?.value || "");
				const optionLabel = String(option?.label || optionValue);
				const selected = optionValue === value ? "selected" : "";
				return `<option value="${escapeHTML(optionValue)}" ${selected}>${escapeHTML(optionLabel)}</option>`;
			}),
		];

		return `
			<div>
				<label class="form-label small fw-bold text-muted">${escapeHTML(field.label)}${requiredLabel}</label>
				<select class="form-select" data-doc-field="${escapeHTML(field.key)}">
					${options.join("")}
				</select>
			</div>
		`;
	}

	return `
		<div>
			<label class="form-label small fw-bold text-muted">${escapeHTML(field.label)}${requiredLabel}</label>
			${renderReferencePicker(field)}
			<input
				type="${escapeHTML(field.type || "text")}"
				class="${inputClass}"
				data-doc-field="${escapeHTML(field.key)}"
				value="${escapeHTML(value)}"
				placeholder="${escapeHTML(field.placeholder || "")}">
		</div>
	`;
}

function renderPayrollRows() {
	if (documentsDraft.documentType !== "payslip") return "";

	const renderGroup = (title, rows, rowType, addLabel, options = {}) => `
		<div class="documents-payroll-group">
			<div class="d-flex justify-content-between align-items-center mb-2">
				<div class="small fw-bold text-muted text-uppercase">${escapeHTML(title)}</div>
				<button type="button" class="btn btn-outline-primary btn-sm" data-doc-payroll-add="${escapeHTML(rowType)}">${escapeHTML(addLabel)}</button>
			</div>
			<div class="vstack gap-2">
				${rows
					.map(
						(row, index) => `
							<div class="row g-2 align-items-center" data-doc-payroll-row="${escapeHTML(`${rowType}:${index}`)}">
								<div class="col-7">
									<input type="text" class="form-control" data-doc-payroll-name="${escapeHTML(`${rowType}:${index}`)}" value="${escapeHTML(row.name || "")}" placeholder="Component name">
								</div>
								<div class="col-4">
									<input type="number" class="form-control" data-doc-payroll-amount="${escapeHTML(`${rowType}:${index}`)}" value="${escapeHTML(row.amount === 0 ? "0" : String(row.amount || ""))}" placeholder="0">
								</div>
								<div class="col-1">
									<button type="button" class="btn btn-outline-danger btn-sm w-100" data-doc-payroll-remove="${escapeHTML(`${rowType}:${index}`)}">-</button>
								</div>
							</div>`,
					)
					.join("")}
			</div>
			${options.note ? `<div class="small text-muted mt-2">${escapeHTML(options.note)}</div>` : ""}
		</div>
	`;

	return `
		<div class="documents-payroll-editor vstack gap-3">
			${renderGroup("Salary + THP Earnings", documentsDraft.payroll.earnings, "earnings", "Add Row")}
			${renderGroup("Deductions", documentsDraft.payroll.deductions, "deductions", "Add Row")}
			${renderGroup("Company-side Benefits", documentsDraft.payroll.companyBenefits || [], "companyBenefits", "Add Row", {
				note: "Shown on payslip notes only; not included in take-home pay.",
			})}
		</div>
	`;
}

function getPayrollRowCollection(type) {
	if (type === "deductions") return documentsDraft.payroll.deductions;
	if (type === "companyBenefits") {
		if (!Array.isArray(documentsDraft.payroll.companyBenefits)) {
			documentsDraft.payroll.companyBenefits = [];
		}
		return documentsDraft.payroll.companyBenefits;
	}
	return documentsDraft.payroll.earnings;
}

function renderPayrollRecordStatus() {
	const section = document.getElementById("doc-payroll-data-section");
	const statusEl = document.getElementById("doc-payroll-record-status");
	if (!section || !statusEl) return;

	const isPayslip = documentsDraft.documentType === "payslip";
	section.classList.toggle("d-none", !isPayslip);
	if (!isPayslip) return;

	const period = String(documentsDraft.fields.period || "").trim();
	const employeeId = String(documentsDraft.employeeId || "").trim();
	const records = Array.isArray(state.hrPayrollRecords) ? state.hrPayrollRecords : [];
	const record = getPayrollRecord(employeeId, period);

	if (record) {
		statusEl.innerHTML = `
			<div class="documents-payroll-status-row">
				<span class="badge bg-success-subtle text-success border">Matched</span>
				<span>${escapeHTML(record.employee_id)} / ${escapeHTML(record.payroll_period)}</span>
				<span class="text-muted">Basic ${escapeHTML(formatCurrencyId(record.basic_salary))}</span>
			</div>
		`;
		return;
	}

	if (!employeeId || !period) {
		statusEl.innerHTML = `<div class="small text-muted">Select employee and payroll period.</div>`;
		return;
	}

	statusEl.innerHTML = `
		<div class="documents-payroll-status-row">
			<span class="badge bg-warning-subtle text-warning border">No row</span>
			<span>${escapeHTML(employeeId)} / ${escapeHTML(period)}</span>
			<span class="text-muted">${records.length} imported row${records.length === 1 ? "" : "s"}</span>
		</div>
	`;
}

function downloadPayrollCsvTemplate() {
	const example = {
		employee_id: documentsDraft.employeeId || "250801",
		payroll_period: documentsDraft.fields.period || CURRENT_PERIOD,
		payroll_cutoff_start: `${CURRENT_PERIOD}-26`,
		payroll_cutoff_end: `${CURRENT_PERIOD}-25`,
		basic_salary: "10000000",
		overtime: "0",
		commission: "0",
		bonus: "0",
		pph21: "0",
		bpjs_kes: "0",
		bpjs_tk: "0",
		other_deduction: "0",
		bpjs_kes_company: "185674",
		bpjs_tk_company: "312000",
		ptkp: "TK/0",
		npwp: "61.823.892.7-004.000",
		nik_number: "",
		grade_level: "Lead/D1",
		job_position: "",
		organization: "",
		notes: "",
	};
	const csv = [
		PAYROLL_CSV_COLUMNS.join(","),
		PAYROLL_CSV_COLUMNS.map((key) => `"${String(example[key] || "").replace(/"/g, '""')}"`).join(","),
	].join("\n");
	const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
	const url = URL.createObjectURL(blob);
	const a = document.createElement("a");
	a.href = url;
	a.download = `payroll-import-template-${CURRENT_PERIOD}.csv`;
	document.body.appendChild(a);
	a.click();
	document.body.removeChild(a);
	URL.revokeObjectURL(url);
}

async function importPayrollCsvFile(file) {
	if (!file) return;
	const text = await file.text();
	const rows = parseCsvRows(text).map((row, index) => {
		const record = payrollRecordFromCsvRow(row);
		return { record, rowNumber: index + 2, errors: validatePayrollRecord(record) };
	});
	if (rows.length === 0) {
		await notify.warn("The file has no payroll rows. Start from the CSV template.");
		return;
	}

	const existing = await fetchHrPayrollRecords();
	let saved = [];
	const imported = await previewPayrollImport({
		rows,
		existing,
		people: state.db || {},
		save: async (records) => {
			saved = await saveHrPayrollRecords(records);
		},
	});
	if (!imported) return;
	await fetchHrPayrollRecords();
	if (documentsDraft.documentType === "payslip") {
		applyPayrollRecord();
		rerenderDocumentWorkspace();
	}
	await notify.success(`${saved.length || rows.length} payroll row(s) imported.`);
}

function renderDynamicFields() {
	const container = document.getElementById("doc-dynamic-fields");
	if (!container) return;

	const template = getTemplate();
	if (!template) {
		container.innerHTML =
			'<div class="small text-muted">Choose a document type to load template fields.</div>';
		return;
	}

	container.innerHTML = `
		${template.fields.map(renderFieldControl).join("")}
		${renderPayrollRows()}
	`;
	bindReferencePickers(container, template.fields);

	container.querySelectorAll("[data-doc-field]").forEach((input) => {
		const eventName = input.tagName === "SELECT" ? "change" : "input";
		input.addEventListener(eventName, (event) => {
			const key = String(event.currentTarget?.dataset?.docField || "");
			documentsDraft.fields[key] = String(event.currentTarget?.value || "");

			if (key === "contract_type") {
				renderTemplateOptions();
				ensureTemplateDefaults();
				syncTemplateEditorWithSelection(true);
				renderTemplateHint();
				renderTemplateEditor();
				renderDynamicFields();
			}

			if (documentsDraft.documentType === "payslip" && key === "period") {
				applyPayrollRecord();
				renderPayrollRecordStatus();
				renderDynamicFields();
			}

			renderPreview();
			refreshValidationState();
		});
	});

	container.querySelectorAll("[data-doc-payroll-add]").forEach((button) => {
		button.addEventListener("click", (event) => {
			const type = String(event.currentTarget?.dataset?.docPayrollAdd || "");
			const targetRows = getPayrollRowCollection(type);
			targetRows.push({ name: "", amount: "" });
			renderDynamicFields();
			refreshValidationState();
			renderPreview();
		});
	});

	container.querySelectorAll("[data-doc-payroll-remove]").forEach((button) => {
		button.addEventListener("click", (event) => {
			const [type, rawIndex] = String(
				event.currentTarget?.dataset?.docPayrollRemove || "",
			).split(":");
			const index = Number(rawIndex);
			const targetRows = getPayrollRowCollection(type);
			targetRows.splice(index, 1);
			if (targetRows.length === 0) targetRows.push({ name: "", amount: "" });
			renderDynamicFields();
			refreshValidationState();
			renderPreview();
		});
	});

	container.querySelectorAll("[data-doc-payroll-name]").forEach((input) => {
		input.addEventListener("input", (event) => {
			const [type, rawIndex] = String(
				event.currentTarget?.dataset?.docPayrollName || "",
			).split(":");
			const index = Number(rawIndex);
			const targetRows = getPayrollRowCollection(type);
			if (targetRows[index]) targetRows[index].name = String(event.currentTarget?.value || "");
			renderPreview();
			refreshValidationState();
		});
	});

	container.querySelectorAll("[data-doc-payroll-amount]").forEach((input) => {
		input.addEventListener("input", (event) => {
			const [type, rawIndex] = String(
				event.currentTarget?.dataset?.docPayrollAmount || "",
			).split(":");
			const index = Number(rawIndex);
			const targetRows = getPayrollRowCollection(type);
			if (targetRows[index]) targetRows[index].amount = String(event.currentTarget?.value || "");
			renderPreview();
			refreshValidationState();
		});
	});
}

function buildPreviewContext() {
	const subject = getSelectedSubject();
	const template = getTemplate();
	const signer = getSelectedSigner();
	if (!subject || !template) return null;

	const values = {};
	template.fields.forEach((field) => {
		values[field.key] = String(documentsDraft.fields?.[field.key] || "").trim();
	});

	const numbers = Object.fromEntries(
		template.fields
			.filter((field) => field.type === "number")
			.map((field) => [field.key, normalizeNumber(values[field.key])]),
	);

	const payroll = {
		earnings: documentsDraft.payroll.earnings
			.map((row) => ({
				name: String(row?.name || "").trim(),
				amount: normalizeNumber(row?.amount),
			}))
			.filter((row) => row.name || row.amount),
		deductions: documentsDraft.payroll.deductions
			.map((row) => ({
				name: String(row?.name || "").trim(),
				amount: normalizeNumber(row?.amount),
			}))
			.filter((row) => row.name || row.amount),
		companyBenefits: (documentsDraft.payroll.companyBenefits || [])
			.map((row) => ({
				name: String(row?.name || "").trim(),
				amount: normalizeNumber(row?.amount),
			}))
			.filter((row) => row.name || row.amount),
	};

	const totals = {
		totalEarnings:
			normalizeNumber(values.basic_salary) +
			payroll.earnings.reduce((sum, row) => sum + row.amount, 0),
		totalDeductions: payroll.deductions.reduce((sum, row) => sum + row.amount, 0),
		totalCompanyBenefits: payroll.companyBenefits.reduce((sum, row) => sum + row.amount, 0),
	};
	totals.netPay = totals.totalEarnings - totals.totalDeductions;

	const formatted = {};
	Object.entries(values).forEach(([key, value]) => {
		if (key === "period") {
			formatted[`${key}_month`] = formatMonthLabel(value);
			return;
		}
		if (key === "payroll_cutoff_start" || key === "payroll_cutoff_end") {
			formatted[key] = formatDateShort(value);
			return;
		}
		if (key.includes("date") || key.includes("day")) {
			formatted[key] = formatDateLong(value);
			return;
		}
		formatted[key] = escapeHTML(value || "-");
	});

	Object.entries(numbers).forEach(([key, value]) => {
		formatted[`${key}_currency`] = formatCurrencyId(value);
	});

	const signerName = escapeHTML(
		String(signer?.name || state.currentUser?.name || "HR Representative"),
	);
	const signerRole = escapeHTML(
		String(documentsDraft.signerRoleOverride || signer?.position || signer?.role || "HR"),
	);

	return {
		subject,
		employee: subject,
		template,
		values,
		numbers,
		formatted,
		payroll,
		totals,
		salaryRecord: getPayrollRecord(),
		companyName: escapeHTML(
			String(state.appSettings?.company_name || "").trim() || "Company",
		),
		appName: escapeHTML(
			String(state.appSettings?.app_name || "").trim() || "HR Performance Suite",
		),
		subjectName: escapeHTML(String(subject.name || subject.id || "Employee")),
		subjectPosition: escapeHTML(String(subject.position || "-")),
		subjectDepartment: escapeHTML(String(subject.department || "-")),
		subjectJobLevel: escapeHTML(String(subject.job_level || "-")),
		subjectPlaceOfBirth: escapeHTML(String(subject.place_of_birth || "-")),
		subjectDateOfBirth: escapeHTML(formatDateLong(subject.date_of_birth || "")),
		subjectAddress: escapeHTML(String(subject.address || "-")),
		subjectNik: escapeHTML(String(subject.nik_number || "-")),
		signerName,
		signerRole,
		signerHasImage: Boolean(signer?.signature_image_url),
		recipientHasImage: Boolean(subject?.signature_image_url),
	};
}

function renderSignaturePlaceholderCard({
	label,
	name,
	role,
	hasDigitalImage = false,
} = {}) {
	const digitalText = hasDigitalImage
		? "Digital signature image on file. Exported document can place the e-sign here."
		: "Digital signature placeholder. Upload an image later or keep this as e-sign placement.";
	return `
		<div class="documents-preview-signature-card">
			<p class="documents-preview-signature-label">${escapeHTML(String(label || "Signature"))}</p>
			<div class="documents-preview-signature-box">
				<div class="documents-preview-signature-box-copy">${escapeHTML(digitalText)}</div>
				<div class="documents-preview-signature-box-line"></div>
				<div class="documents-preview-signature-box-copy">Wet signature area for printed copy</div>
			</div>
			<p class="mb-0"><strong>${name}</strong></p>
			<p class="small text-muted mb-0">${role}</p>
		</div>
	`;
}

function renderSignatureBlock(ctx, options = {}) {
	const recipientTitle =
		documentsDraft.documentType === "offer_letter"
			? "Candidate acknowledgment"
			: "Employee acknowledgment";

	return `
		<div class="documents-preview-signature-grid">
			${renderSignaturePlaceholderCard({
				label: "Approved by",
				name: ctx.signerName,
				role: ctx.signerRole,
				hasDigitalImage: ctx.signerHasImage,
			})}
			${
				options.includeRecipient
					? renderSignaturePlaceholderCard({
							label: recipientTitle,
							name: ctx.subjectName,
							role: ctx.subjectPosition,
							hasDigitalImage: ctx.recipientHasImage,
					  })
					: ""
			}
		</div>
	`;
}

function numberToBahasaWords(value) {
	const units = [
		"",
		"satu",
		"dua",
		"tiga",
		"empat",
		"lima",
		"enam",
		"tujuh",
		"delapan",
		"sembilan",
		"sepuluh",
		"sebelas",
	];
	const n = Math.floor(Math.abs(Number(value) || 0));
	if (n < 12) return units[n];
	if (n < 20) return `${numberToBahasaWords(n - 10)} belas`;
	if (n < 100) {
		const tens = Math.floor(n / 10);
		const rest = n % 10;
		return `${numberToBahasaWords(tens)} puluh ${numberToBahasaWords(rest)}`.trim();
	}
	if (n < 200) return `seratus ${numberToBahasaWords(n - 100)}`.trim();
	if (n < 1000) {
		const hundreds = Math.floor(n / 100);
		const rest = n % 100;
		return `${numberToBahasaWords(hundreds)} ratus ${numberToBahasaWords(rest)}`.trim();
	}
	if (n < 2000) return `seribu ${numberToBahasaWords(n - 1000)}`.trim();
	if (n < 1000000) {
		const thousands = Math.floor(n / 1000);
		const rest = n % 1000;
		return `${numberToBahasaWords(thousands)} ribu ${numberToBahasaWords(rest)}`.trim();
	}
	if (n < 1000000000) {
		const millions = Math.floor(n / 1000000);
		const rest = n % 1000000;
		return `${numberToBahasaWords(millions)} juta ${numberToBahasaWords(rest)}`.trim();
	}
	return String(n);
}

function buildTemplateVariables(ctx) {
	return {
		company_name: ctx.companyName,
		app_name: ctx.appName,
		employee_name: ctx.subjectName,
		legal_name: escapeHTML(String(ctx.subject.legal_name || ctx.subject.name || "-")),
		place_of_birth: ctx.subjectPlaceOfBirth,
		date_of_birth: ctx.subjectDateOfBirth,
		address: ctx.subjectAddress,
		nik_number: ctx.subjectNik,
		employee_id: escapeHTML(String(ctx.subject.id || "-")),
		employee_position: ctx.subjectPosition,
		job_title: ctx.subjectPosition,
		job_level: ctx.subjectJobLevel,
		department: ctx.subjectDepartment,
		signer_name: ctx.signerName,
		signer_title: ctx.signerRole,
		contract_type: ctx.formatted.contract_type || "-",
		contract_duration: ctx.formatted.contract_duration || "-",
		probation_duration: ctx.formatted.probation_duration || "-",
		nomor_surat: ctx.formatted.nomor_surat || "-",
		letter_date: ctx.formatted.letter_date || "-",
		start_date: ctx.formatted.start_date || "-",
		contract_start_date: ctx.formatted.contract_start_date || "-",
		work_location: ctx.formatted.work_location || "-",
		basic_salary: ctx.formatted.basic_salary_currency || "IDR 0",
		salary_in_words: escapeHTML(
			`${numberToBahasaWords(ctx.numbers.basic_salary || 0).replace(/\s+/g, " ").trim()} rupiah`,
		),
		payroll_period: ctx.formatted.period_month || "-",
		payroll_cutoff_start: ctx.formatted.payroll_cutoff_start || "-",
		payroll_cutoff_end: ctx.formatted.payroll_cutoff_end || "-",
		grade_level: ctx.formatted.grade_level || "-",
		ptkp: ctx.formatted.ptkp || "-",
		npwp: ctx.formatted.npwp || "-",
		warning_level: ctx.formatted.warning_level || "-",
		last_working_day: ctx.formatted.last_working_day || "-",
		termination_reason: formatMultiline(ctx.values.termination_reason || ""),
	};
}

function renderTemplateBlocksPreview(ctx) {
	const blocks = Array.isArray(ctx.template?.record?.body_json) ? ctx.template.record.body_json : [];
	if (blocks.length === 0) return "";
	const variables = buildTemplateVariables(ctx);
	return blocks
		.map((block) => {
			if (block?.type === "page_break") return '<div class="documents-preview-break">Page break</div>';
			const rawText = String(block?.text || "");
			const interpolated = rawText.replace(/\{\{\s*([\w_]+)\s*\}\}/g, (_, key) => {
				return variables[key] ?? "-";
			});
			if (!interpolated.trim()) return "";
			return `<div class="documents-preview-block"><p>${interpolated}</p></div>`;
		})
		.join("");
}

function renderTemplatePreview(ctx) {
	const templateBody = renderTemplateBlocksPreview(ctx);
	switch (documentsDraft.documentType) {
		case "offer_letter": {
			const durationCopy =
				ctx.values.contract_type === "PKWTT"
					? `Probation period: <strong>${ctx.formatted.probation_duration}</strong>.`
					: `Contract duration: <strong>${ctx.formatted.contract_duration}</strong>.`;
			return `
				<div class="documents-preview-block">
					<p>Date: ${ctx.formatted.letter_date}</p>
					<p>Nomor Surat: <strong>${ctx.formatted.nomor_surat}</strong></p>
					<p>Contract Type: <strong>${ctx.formatted.contract_type}</strong></p>
				</div>
				${templateBody || `<div class="documents-preview-block">
					<p>Dear ${ctx.subjectName},</p>
					<p>We are pleased to offer you the position of <strong>${ctx.subjectPosition}</strong> in <strong>${ctx.subjectDepartment}</strong> effective on <strong>${ctx.formatted.start_date}</strong>.</p>
					<p>${durationCopy}</p>
					<p>Base monthly salary: <strong>${ctx.formatted.basic_salary_currency}</strong>.</p>
				</div>`}
				${
					ctx.values.benefits
						? `<div class="documents-preview-block"><p><strong>Benefits</strong><br>${formatMultiline(ctx.values.benefits)}</p></div>`
						: ""
				}
				${renderSignatureBlock(ctx, { includeRecipient: true })}
			`;
		}
		case "employment_contract":
			return `
				<div class="documents-preview-block">
					<p>Contract Number: <strong>${ctx.formatted.contract_number}</strong></p>
					<p>Date: ${ctx.formatted.letter_date}</p>
					<p>Contract Type: <strong>${ctx.formatted.contract_type}</strong></p>
				</div>
				${templateBody || `<div class="documents-preview-block">
					<p>This employment agreement is made between <strong>${ctx.companyName}</strong> and <strong>${ctx.subjectName}</strong> for the role of <strong>${ctx.subjectPosition}</strong>.</p>
					<p>Department: <strong>${ctx.subjectDepartment}</strong>. Job level: <strong>${ctx.subjectJobLevel}</strong>.</p>
					<p>Place / DoB: <strong>${ctx.subjectPlaceOfBirth}</strong> / <strong>${ctx.subjectDateOfBirth}</strong>.</p>
					<p>Address: <strong>${ctx.subjectAddress}</strong>. NIK: <strong>${ctx.subjectNik}</strong>.</p>
					<p>Start date: <strong>${ctx.formatted.contract_start_date}</strong>. Work location: <strong>${ctx.formatted.work_location}</strong>.</p>
					<p>${
						ctx.values.contract_type === "PKWTT"
							? `Probation duration: <strong>${ctx.formatted.probation_duration}</strong>.`
							: `Contract duration: <strong>${ctx.formatted.contract_duration}</strong>.`
					}</p>
					<p>Base monthly salary: <strong>${ctx.formatted.basic_salary_currency}</strong>.</p>
				</div>`}
				${
					ctx.values.job_description
						? `<div class="documents-preview-block"><p><strong>Job Description</strong><br>${formatMultiline(ctx.values.job_description)}</p></div>`
						: ""
				}
				${renderSignatureBlock(ctx, { includeRecipient: true })}
			`;
		case "payslip":
			return `
				<div class="documents-preview-block">
					<div class="documents-payslip-title-row">
						<div>
							<p><strong>${ctx.subjectName}</strong></p>
							<p class="mb-0">ID / Name: ${escapeHTML(String(ctx.subject.id || "-"))} / ${ctx.subjectName}</p>
						</div>
						<div class="documents-payslip-confidential">CONFIDENTIAL</div>
					</div>
					<div class="documents-payslip-meta-grid">
						<div>
							<div><span>Payroll cut off</span><strong>${ctx.formatted.payroll_cutoff_start} - ${ctx.formatted.payroll_cutoff_end}</strong></div>
							<div><span>Job position</span><strong>${escapeHTML(ctx.values.job_position || ctx.subject.position || "-")}</strong></div>
							<div><span>Organization</span><strong>${escapeHTML(ctx.values.organization || ctx.subject.department || "-")}</strong></div>
						</div>
						<div>
							<div><span>Grade / Level</span><strong>${ctx.formatted.grade_level || "-"}</strong></div>
							<div><span>PTKP</span><strong>${ctx.formatted.ptkp || "-"}</strong></div>
							<div><span>NPWP</span><strong>${ctx.formatted.npwp || "-"}</strong></div>
							<div><span>NIK</span><strong>${ctx.formatted.nik_number || ctx.subjectNik}</strong></div>
						</div>
					</div>
				</div>
				<div class="documents-preview-block">
					<div class="documents-payslip-grid">
						<table class="table table-sm documents-preview-table mb-0">
							<thead><tr><th colspan="2">Salary + Tunjangan THP</th></tr></thead>
							<tbody>
								<tr><td>Basic Salary (gross)</td><td class="text-end">${formatPayslipAmount(ctx.numbers.basic_salary)}</td></tr>
								${ctx.payroll.earnings.map((row) => `<tr><td>${escapeHTML(row.name || "Allowance")}</td><td class="text-end">${formatPayslipAmount(row.amount)}</td></tr>`).join("")}
								<tr class="fw-semibold"><td>Total salary + tunjangan THP</td><td class="text-end">${formatPayslipAmount(ctx.totals.totalEarnings)}</td></tr>
							</tbody>
						</table>
						<table class="table table-sm documents-preview-table mb-0">
							<thead><tr><th colspan="2">Potongan / Deductions</th></tr></thead>
							<tbody>
								${ctx.payroll.deductions.map((row) => `<tr><td>${escapeHTML(row.name || "Deduction")}</td><td class="text-end">${formatPayslipAmount(row.amount)}</td></tr>`).join("")}
								<tr class="fw-semibold"><td>Total deductions</td><td class="text-end">${formatPayslipAmount(ctx.totals.totalDeductions)}</td></tr>
							</tbody>
						</table>
					</div>
				</div>
				<div class="documents-preview-block">
					<table class="table table-sm documents-preview-table mb-0">
						<thead><tr><th colspan="2">Tunjangan Note Only (Company Side)</th></tr></thead>
						<tbody>
							${ctx.payroll.companyBenefits.map((row) => `<tr><td>${escapeHTML(row.name || "Benefit")}</td><td class="text-end">${formatPayslipAmount(row.amount)}</td></tr>`).join("")}
							<tr class="fw-semibold"><td>Total note-only benefits</td><td class="text-end">${formatPayslipAmount(ctx.totals.totalCompanyBenefits)}</td></tr>
						</tbody>
					</table>
				</div>
				<div class="documents-payslip-thp">
					<span>Take Home Pay Salary</span>
					<strong>${formatCurrencyId(ctx.totals.netPay).replace("IDR", "Rp")}</strong>
				</div>
				<div class="text-end small text-muted">Digitally signed by ${ctx.signerName}</div>
			`;
		case "warning_letter":
			return `
				<div class="documents-preview-block">
					<p>Date: ${ctx.formatted.letter_date}</p>
					<p>Reference: ${ctx.formatted.warning_level}</p>
				</div>
				${templateBody || `<div class="documents-preview-block">
					<p>To: ${ctx.subjectName} (${ctx.subjectPosition})</p>
					<p>This letter serves as <strong>${ctx.formatted.warning_level}</strong> based on the following findings:</p>
					<p>${formatMultiline(ctx.values.offense_details)}</p>
					<p>This warning is valid for <strong>${ctx.formatted.validity_period}</strong> from the date of issuance.</p>
				</div>`}
				${ctx.values.offense_impact ? `<div class="documents-preview-block"><p><strong>Outcome to Company:</strong><br>${formatMultiline(ctx.values.offense_impact)}</p></div>` : ""}
				${ctx.values.corrective_actions ? `<div class="documents-preview-block"><p><strong>Corrective Actions:</strong><br>${formatMultiline(ctx.values.corrective_actions)}</p></div>` : ""}
				${renderSignatureBlock(ctx)}
			`;
		case "termination_letter":
			return `
				<div class="documents-preview-block">
					<p>Date: ${ctx.formatted.letter_date}</p>
					<p>Subject: Employment Termination Notice</p>
				</div>
				${templateBody || `<div class="documents-preview-block">
					<p>Dear ${ctx.subjectName},</p>
					<p>This letter confirms the termination of your employment as <strong>${ctx.subjectPosition}</strong> effective on <strong>${ctx.formatted.last_working_day}</strong>.</p>
					<p><strong>Reason:</strong><br>${formatMultiline(ctx.values.termination_reason)}</p>
				</div>`}
				${ctx.values.legal_basis ? `<div class="documents-preview-block"><p><strong>Legal Basis:</strong><br>${formatMultiline(ctx.values.legal_basis)}</p></div>` : ""}
				${ctx.values.company_policy_basis ? `<div class="documents-preview-block"><p><strong>Company Policy:</strong><br>${formatMultiline(ctx.values.company_policy_basis)}</p></div>` : ""}
				${ctx.values.outcome_summary ? `<div class="documents-preview-block"><p><strong>Outcome:</strong><br>${formatMultiline(ctx.values.outcome_summary)}</p></div>` : ""}
				${ctx.values.sanction_text ? `<div class="documents-preview-block"><p><strong>Sanction / Punishment:</strong><br>${formatMultiline(ctx.values.sanction_text)}</p></div>` : ""}
				${ctx.values.severance_details ? `<div class="documents-preview-block"><p><strong>Severance Details:</strong><br>${formatMultiline(ctx.values.severance_details)}</p></div>` : ""}
				${renderSignatureBlock(ctx)}
			`;
		default:
			return "";
	}
}

function renderPreview() {
	const previewEl = document.getElementById("doc-preview");
	if (!previewEl) return;

	const ctx = buildPreviewContext();
	if (!ctx) {
		previewEl.innerHTML = `
			<div class="documents-preview-empty">
				Select document type and complete the subject details to start preview.
			</div>
		`;
		return;
	}

	const logoUrl = String(state.appSettings?.document_logo_url || "").trim();
	if (documentsDraft.surfaceMode === "edit") {
		previewEl.innerHTML = `
			<div class="documents-preview-header">
				<div>
					<div class="documents-preview-company">${ctx.companyName}</div>
					<div class="documents-preview-app">${ctx.appName}</div>
				</div>
				${logoUrl ? `<img src="${escapeHTML(logoUrl)}" alt="Company logo" class="documents-preview-logo">` : ""}
			</div>
			<hr class="my-3">
			<div class="documents-preview-title">${escapeHTML(ctx.template.displayTitle || ctx.template.label)}</div>
			<div class="documents-preview-meta small text-muted mb-3">
				A4 template editor. Edit the body directly on the page. Dynamic signature and generated sections still use the document setup values.
			</div>
			<div class="d-flex align-items-center gap-2 mb-2">
				<button id="doc-page-break-btn" type="button" class="btn btn-sm btn-outline-secondary">Insert page break</button>
				<span class="small text-muted">Adds a new page after the line you are on. Typing --- on its own line does the same.</span>
			</div>
			<div
				id="doc-template-canvas-editor"
				class="documents-template-canvas"
				contenteditable="true"
				spellcheck="false"
				data-placeholder="Type the body of the document here. Use placeholders like {{employee_name}} or {{salary_in_words}}."
			>${renderTemplateCanvasBody()}</div>
			<div class="documents-template-canvas-footer">
				${renderSignatureBlock(ctx, {
					includeRecipient: ["offer_letter", "employment_contract"].includes(
						documentsDraft.documentType,
					),
				})}
			</div>
		`;

		const canvasEditor = document.getElementById("doc-template-canvas-editor");
		if (canvasEditor) {
			canvasEditor.addEventListener("input", (event) => {
				templateEditorDraft.bodyText = normalizeMultilineText(
					event.currentTarget?.innerText || "",
				);
				templateEditorDraft.dirty = true;
				templateEditorDraft.saveState = "idle";
				templateEditorDraft.statusText = "Unsaved changes in template editor.";
				refreshTemplateEditorStatus();
			});
			const breakButton = document.getElementById("doc-page-break-btn");
			// Keep the cursor where it is when the button is pressed.
			breakButton?.addEventListener("mousedown", (event) => event.preventDefault());
			breakButton?.addEventListener("click", () => insertPageBreak(canvasEditor));
		}
		return;
	}

	previewEl.innerHTML = `
		<div class="documents-preview-header">
			<div>
				<div class="documents-preview-company">${ctx.companyName}</div>
				<div class="documents-preview-app">${ctx.appName}</div>
			</div>
			${logoUrl ? `<img src="${escapeHTML(logoUrl)}" alt="Company logo" class="documents-preview-logo">` : ""}
		</div>
		<hr class="my-3">
		<div class="documents-preview-title">${escapeHTML(ctx.template.displayTitle || ctx.template.label)}</div>
		<div class="documents-preview-meta small text-muted mb-3">
			Subject ID: ${escapeHTML(String(ctx.subject.id || "-"))}
		</div>
		${renderTemplatePreview(ctx)}
	`;
}

function renderValidationFeedback(missingFields) {
	const feedbackEl = document.getElementById("doc-validation-feedback");
	if (!feedbackEl) return;

	if (!documentsDraft.documentType) {
		feedbackEl.className = "small text-muted";
		feedbackEl.textContent = "";
		return;
	}

	if (missingFields.length === 0) {
		feedbackEl.className = "small text-success";
		feedbackEl.textContent = "All required fields are complete. Ready to export PDF.";
		return;
	}

	feedbackEl.className = "small text-warning";
	feedbackEl.textContent = `Required fields missing: ${missingFields.map((field) => field.label).join(", ")}.`;
}

function markInvalidFields(missingFields) {
	const missingKeys = new Set(missingFields.map((field) => field.key));
	document.querySelectorAll("#doc-dynamic-fields [data-doc-field]").forEach((input) => {
		const key = String(input?.dataset?.docField || "");
		if (missingKeys.has(key)) input.classList.add("is-invalid");
		else input.classList.remove("is-invalid");
	});

	const employeeSelect = document.getElementById("doc-employee-select");
	if (employeeSelect) {
		employeeSelect.classList.toggle("is-invalid", missingKeys.has("employeeId"));
	}
	const signerSelect = document.getElementById("doc-signer-select");
	if (signerSelect) {
		signerSelect.classList.toggle("is-invalid", missingKeys.has("signer"));
	}
	const manualName = document.getElementById("doc-manual-name");
	if (manualName) {
		manualName.classList.toggle("is-invalid", missingKeys.has("manual_identity"));
	}
}

function refreshValidationState() {
	const missingFields = getMissingRequiredFields();
	const ready = isDraftReady();
	const downloadBtn = document.getElementById("doc-download-btn");

	if (downloadBtn) {
		downloadBtn.disabled = !ready;
		downloadBtn.title = ready
			? "Download the generated PDF file."
			: "Complete required fields first.";
	}

	renderValidationFeedback(missingFields);
	markInvalidFields(missingFields);
}

function setControlsDisabled(disabled) {
	[
		"doc-subject-mode",
		"doc-employee-select",
		"doc-type-select",
		"doc-template-select",
		"doc-surface-preview-btn",
		"doc-surface-edit-btn",
		"doc-template-save-btn",
		"doc-template-reset-btn",
		"doc-signer-select",
		"doc-signer-role-override",
		"doc-download-btn",
		"doc-reset-btn",
		"doc-payroll-template-btn",
		"doc-payroll-import-btn",
	].forEach((id) => {
		const el = document.getElementById(id);
		if (el) el.disabled = Boolean(disabled);
	});

	document
		.querySelectorAll(
			"#doc-dynamic-fields input, #doc-dynamic-fields select, #doc-dynamic-fields textarea, #doc-manual-identity-wrap input, #doc-manual-identity-wrap textarea, #doc-template-editor input, #doc-template-editor textarea, #doc-template-editor button",
		)
		.forEach((field) => {
			field.disabled = Boolean(disabled);
		});
}

function rerenderDocumentWorkspace() {
	renderSurfaceModeControls();
	renderSubjectModeOptions();
	renderEmployeeOptions();
	renderSignerOptions();
	renderTemplateOptions();
	renderTemplateHint();
	renderTemplateEditor();
	renderSubjectSourceSection();
	renderSignerSummary();
	renderDynamicFields();
	renderPayrollRecordStatus();
	renderPreview();
	refreshValidationState();
}

function bindSetupHandlers() {
	const employeeSelect = document.getElementById("doc-employee-select");
	const typeSelect = document.getElementById("doc-type-select");
	const subjectModeSelect = document.getElementById("doc-subject-mode");
	const templateSelect = document.getElementById("doc-template-select");
	const surfacePreviewBtn = document.getElementById("doc-surface-preview-btn");
	const surfaceEditBtn = document.getElementById("doc-surface-edit-btn");
	const signerSelect = document.getElementById("doc-signer-select");
	const signerRoleInput = document.getElementById("doc-signer-role-override");
	const downloadBtn = document.getElementById("doc-download-btn");
	const resetBtn = document.getElementById("doc-reset-btn");
	const payrollTemplateBtn = document.getElementById("doc-payroll-template-btn");
	const payrollImportBtn = document.getElementById("doc-payroll-import-btn");
	const payrollImportInput = document.getElementById("doc-payroll-import-input");

	if (employeeSelect) {
		employeeSelect.onchange = (event) => {
			documentsDraft.employeeId = String(event.target?.value || "");
			hydratePayslipDefaultsFromSubject();
			applyPayrollRecord();
			renderDynamicFields();
			renderPayrollRecordStatus();
			renderPreview();
			refreshValidationState();
		};
	}

	if (subjectModeSelect) {
		subjectModeSelect.onchange = (event) => {
			const nextMode = String(event.target?.value || "employee");
			documentsDraft.subjectMode = isSubjectModeAllowed(documentsDraft.documentType, nextMode)
				? nextMode
				: defaultSubjectModeForType(documentsDraft.documentType);
			rerenderDocumentWorkspace();
		};
	}

	if (typeSelect) {
		typeSelect.onchange = (event) => {
			const nextType = String(event.target?.value || "");
			if (nextType !== documentsDraft.documentType) {
				documentsDraft.documentType = nextType;
				clearTemplateDraftMode();
				documentsDraft.templateId = "";
				documentsDraft.fields = {};
				documentsDraft.subjectMode = defaultSubjectModeForType(nextType);
				if (documentsDraft.subjectMode === "manual") {
					documentsDraft.employeeId = "";
				}
				resetPayrollRows();
			}
			ensureTemplateDefaults();
			applyPayrollRecord();
			syncTemplateEditorWithSelection(true);
			rerenderDocumentWorkspace();
		};
	}

	if (templateSelect) {
		templateSelect.onchange = (event) => {
			clearTemplateDraftMode();
			documentsDraft.templateId = String(event.target?.value || "");
			syncTemplateEditorWithSelection(true);
			renderTemplateHint();
			renderTemplateEditor();
			renderPreview();
			refreshValidationState();
		};
	}

	if (surfacePreviewBtn) {
		surfacePreviewBtn.onclick = () => {
			documentsDraft.surfaceMode = "preview";
			renderSurfaceModeControls();
			renderPreview();
		};
	}

	if (surfaceEditBtn) {
		surfaceEditBtn.onclick = () => {
			documentsDraft.surfaceMode = "edit";
			renderSurfaceModeControls();
			renderPreview();
		};
	}

	if (signerSelect) {
		signerSelect.onchange = (event) => {
			documentsDraft.signerId = String(event.target?.value || "");
			renderSignerSummary();
			renderPreview();
			refreshValidationState();
		};
	}

	if (signerRoleInput) {
		signerRoleInput.oninput = (event) => {
			documentsDraft.signerRoleOverride = String(event.target?.value || "");
			renderSignerSummary();
			renderPreview();
		};
	}

	if (downloadBtn) {
		downloadBtn.onclick = async () => {
			if (downloadBtn.disabled) return;
			if (!canAccessDocuments()) {
				await notify.error("Access denied. HR or Superadmin role is required.");
				return;
			}
			try {
				const context = buildPreviewContext();
				if (!context) throw new Error("Document data is not ready for export.");
				const { generateHrDocumentPdf } = await import("../lib/pdfTemplates.js");

				const exportValues = {
					...context.values,
					probation_period:
						context.values.probation_duration || context.values.probation_period || "",
					contract_duration: context.values.contract_duration || "",
					allowances: context.payroll.earnings.reduce((sum, row) => sum + row.amount, 0),
					deductions: context.payroll.deductions.reduce((sum, row) => sum + row.amount, 0),
				};

				const { doc, filename } = await generateHrDocumentPdf({
					type: documentsDraft.documentType,
					employee: {
						id: context.subject.id,
						name: context.subject.name,
						legal_name: context.subject.legal_name,
						position: context.subject.position,
						department: context.subject.department,
						job_level: context.subject.job_level,
						nik_number: context.subject.nik_number,
						place_of_birth: context.subject.place_of_birth,
						date_of_birth: context.subject.date_of_birth,
						address: context.subject.address,
					},
					values: exportValues,
					branding: {
						companyName: String(state.appSettings?.company_name || "").trim(),
						appName: String(state.appSettings?.app_name || "").trim(),
						logoUrl: String(state.appSettings?.document_logo_url || "").trim(),
						documentFooterText: String(state.appSettings?.document_footer_text || "").trim(),
						defaultWatermark: String(
							state.appSettings?.document_default_watermark || "Confidential",
						).trim(),
					},
					signer: {
						name: String(getSelectedSigner()?.name || state.currentUser?.name || "HR Representative"),
						role: String(
							documentsDraft.signerRoleOverride ||
								getSelectedSigner()?.position ||
								state.currentUser?.role ||
								"hr",
						),
						signatureImageUrl: String(getSelectedSigner()?.signature_image_url || "").trim(),
					},
					recipientSigner: {
						name: String(context.subject.name || ""),
						role: String(context.subject.position || ""),
						signatureImageUrl: String(context.subject.signature_image_url || "").trim(),
					},
					template: context.template.record || null,
					payroll: context.payroll,
				});

				doc.save(filename);

				try {
					const pdfBlob = doc.output("blob");
					await saveHrDocumentArchive(
						{
							employee_id: context.subject.id,
							document_type: documentsDraft.documentType,
							filename,
							generated_by: state.currentUser?.id || "",
							generated_at: new Date().toISOString(),
							metadata: {
								employee_name: context.subject.name || "",
								template_id: documentsDraft.templateId || "",
								signer_id: documentsDraft.signerId || "",
							},
						},
						pdfBlob,
					);
					renderDocumentArchive(state.hrDocumentArchive);
				} catch (archiveError) {
					debugError("Archive save failed:", archiveError);
				}

				if (documentsDraft.documentType === "warning_letter" && state.db?.[context.subject.id]) {
					const spUntil = parseValidityToDate(
						context.values.letter_date || TODAY_ISO,
						context.values.validity_period,
					);
					const nextRecord = {
						...state.db[context.subject.id],
						active_sp_level: String(context.values.warning_level || ""),
						active_sp_until: spUntil || null,
						active_sp_reason: String(context.values.offense_details || "").trim() || null,
					};
					await saveEmployee(nextRecord, { sync: [] });
				}

				await logActivity({
					action: "document.generate",
					entityType: "employee_document",
					entityId: context.subject.id,
					details: {
						document_type: documentsDraft.documentType,
						employee_id: context.subject.id,
						employee_name: context.subject.name || "",
						filename,
						subject_mode: documentsDraft.subjectMode,
						signer_id: documentsDraft.signerId || "",
						template_id: documentsDraft.templateId || "",
						active_sp_level:
							documentsDraft.documentType === "warning_letter"
								? String(context.values.warning_level || "")
								: "",
						active_sp_until:
							documentsDraft.documentType === "warning_letter"
								? parseValidityToDate(
										context.values.letter_date || TODAY_ISO,
										context.values.validity_period,
								  )
								: "",
						termination_reason:
							documentsDraft.documentType === "termination_letter"
								? String(context.values.termination_reason || "")
								: "",
						termination_legal_basis:
							documentsDraft.documentType === "termination_letter"
								? String(context.values.legal_basis || "")
								: "",
						termination_company_policy:
							documentsDraft.documentType === "termination_letter"
								? String(context.values.company_policy_basis || "")
								: "",
						termination_outcome:
							documentsDraft.documentType === "termination_letter"
								? String(context.values.outcome_summary || "")
								: "",
						termination_sanction:
							documentsDraft.documentType === "termination_letter"
								? String(context.values.sanction_text || "")
								: "",
						generated_by: state.currentUser?.id || "",
					},
				});
				await notify.success(`PDF exported: ${filename}`, "Export Complete");
			} catch (error) {
				await notify.error(
					`Failed to export PDF: ${error?.message || String(error)}`,
					"Export Failed",
				);
			}
		};
	}

	if (resetBtn) {
		resetBtn.onclick = () => resetDocumentsWorkspace();
	}

	if (payrollTemplateBtn) {
		payrollTemplateBtn.onclick = () => downloadPayrollCsvTemplate();
	}

	if (payrollImportBtn && payrollImportInput) {
		payrollImportBtn.onclick = () => payrollImportInput.click();
		payrollImportInput.onchange = async (event) => {
			const file = event.target?.files?.[0];
			event.target.value = "";
			try {
				await importPayrollCsvFile(file);
			} catch (error) {
				await notify.error(
					`Failed to import payroll data: ${error?.message || String(error)}`,
					"Import Failed",
				);
			}
		};
	}
}

function makeArchiveRow(record) {
	const config = getDocumentConfig(record.document_type);
	const typeLabel = config?.label || record.document_type || "-";
	const employeeName = record.metadata?.employee_name || record.employee_id || "-";
	const date = record.generated_at
		? formatDateTime(record.generated_at)
		: "-";

	const tr = document.createElement("tr");

	const tdFilename = document.createElement("td");
	tdFilename.className = "small";
	tdFilename.textContent = record.filename || "-";

	const tdEmployee = document.createElement("td");
	tdEmployee.className = "small";
	tdEmployee.textContent = employeeName;

	const tdType = document.createElement("td");
	const badge = document.createElement("span");
	badge.className = "badge bg-secondary-subtle text-secondary-emphasis";
	badge.textContent = typeLabel;
	tdType.appendChild(badge);

	const tdDate = document.createElement("td");
	tdDate.className = "small text-muted text-nowrap";
	tdDate.textContent = date;

	const tdActions = document.createElement("td");
	tdActions.className = "text-end";
	const btnGroup = document.createElement("div");
	btnGroup.className = "btn-group btn-group-sm";

	if (record.storage_path) {
		const dlBtn = document.createElement("button");
		dlBtn.className = "btn btn-outline-primary doc-archive-download-btn";
		dlBtn.dataset.id = record.id;
		dlBtn.dataset.path = record.storage_path;
		dlBtn.title = "Download";
		const dlIcon = document.createElement("i");
		dlIcon.className = "bi bi-download";
		dlBtn.appendChild(dlIcon);
		btnGroup.appendChild(dlBtn);
	}

	const signBtn = document.createElement("button");
	signBtn.className = "btn btn-outline-secondary doc-archive-sign-btn";
	signBtn.dataset.id = record.id;
	signBtn.title = "Manage signatures";
	const signIcon = document.createElement("i");
	signIcon.className = "bi bi-pen";
	signBtn.appendChild(signIcon);
	btnGroup.appendChild(signBtn);

	const delBtn = document.createElement("button");
	delBtn.className = "btn btn-outline-danger doc-archive-delete-btn";
	delBtn.dataset.id = record.id;
	delBtn.title = "Delete";
	const delIcon = document.createElement("i");
	delIcon.className = "bi bi-trash";
	delBtn.appendChild(delIcon);
	btnGroup.appendChild(delBtn);

	tdActions.appendChild(btnGroup);
	tr.append(tdFilename, tdEmployee, tdType, tdDate, tdActions);
	return tr;
}

function renderDocumentArchive(records) {
	const empty = document.getElementById("doc-archive-empty");
	const table = document.getElementById("doc-archive-table");
	const tbody = document.getElementById("doc-archive-tbody");
	if (!empty || !table || !tbody) return;

	const list = Array.isArray(records) ? records : [];
	if (list.length === 0) {
		empty.classList.remove("d-none");
		table.classList.add("d-none");
		return;
	}

	empty.classList.add("d-none");
	table.classList.remove("d-none");
	tbody.replaceChildren(...list.map(makeArchiveRow));
}

let archiveHandlersBound = false;

function bindArchiveHandlers() {
	if (archiveHandlersBound) return;
	archiveHandlersBound = true;

	const refreshBtn = document.getElementById("doc-archive-refresh-btn");
	if (refreshBtn) {
		refreshBtn.onclick = async () => {
			refreshBtn.disabled = true;
			await fetchHrDocumentArchive();
			renderDocumentArchive(state.hrDocumentArchive);
			refreshBtn.disabled = false;
		};
	}

	const tbody = document.getElementById("doc-archive-tbody");
	if (tbody) {
		tbody.addEventListener("click", async (event) => {
			const downloadBtn = event.target.closest(".doc-archive-download-btn");
			if (downloadBtn) {
				const storagePath = downloadBtn.dataset.path;
				if (!storagePath) return;
				try {
					downloadBtn.disabled = true;
					const url = await getHrDocumentArchiveUrl({ storage_path: storagePath });
					if (url) window.open(url, "_blank");
				} catch (err) {
					await notify.error(`Download failed: ${err?.message || String(err)}`);
				} finally {
					downloadBtn.disabled = false;
				}
				return;
			}

			const signManageBtn = event.target.closest(".doc-archive-sign-btn");
			if (signManageBtn) {
				const id = signManageBtn.dataset.id;
				const record = (Array.isArray(state.hrDocumentArchive)
					? state.hrDocumentArchive
					: []
				).find((r) => String(r.id) === String(id));
				if (record) await openSignatureManager(record);
				return;
			}

			const deleteBtn = event.target.closest(".doc-archive-delete-btn");
			if (deleteBtn) {
				const id = deleteBtn.dataset.id;
				if (!id) return;
				try {
					deleteBtn.disabled = true;
					await deleteHrDocumentArchive(id);
					renderDocumentArchive(state.hrDocumentArchive);
				} catch (err) {
					await notify.error(`Delete failed: ${err?.message || String(err)}`);
					deleteBtn.disabled = false;
				}
			}
		});
	}
}

function mapSignerRole(role) {
	const value = String(role || "").toLowerCase();
	if (value === "manager") return "manager";
	if (value === "hr" || value === "director" || value === "superadmin") return "hr";
	return "employee";
}

function signatureStatusBadge(status) {
	const value = String(status || "pending").toLowerCase();
	if (value === "signed") return '<span class="badge bg-success-subtle text-success border">Signed</span>';
	if (value === "declined") return '<span class="badge bg-danger-subtle text-danger border">Declined</span>';
	return '<span class="badge bg-warning-subtle text-warning-emphasis border">Pending</span>';
}

function renderSignatureRequestRows(requests) {
	const list = Array.isArray(requests) ? requests : [];
	if (list.length === 0) {
		return '<div class="small text-muted">No signature requests yet.</div>';
	}
	return list
		.map((req) => {
			const signer = state.db?.[req.signer_employee_id];
			const name = signer?.name || req.signer_employee_id || "-";
			const meta = `${escapeHTML(String(name))} <span class="text-muted">(${escapeHTML(String(req.signer_role || "-"))})</span>`;
			const viewBtn = req.signature_storage_path
				? `<button type="button" class="btn btn-sm btn-link p-0 sig-view-btn" data-id="${escapeHTML(String(req.id))}">View</button>`
				: "";
			const decline = req.decline_reason
				? `<div class="small text-danger">Reason: ${escapeHTML(String(req.decline_reason))}</div>`
				: "";
			return `
			<div class="d-flex justify-content-between align-items-start gap-2 border-bottom py-2">
				<div class="small">
					<div class="fw-semibold">${meta}</div>
					${decline}
				</div>
				<div class="text-end small">
					${signatureStatusBadge(req.status)}
					<div class="mt-1 d-flex gap-2 justify-content-end">
						${viewBtn}
						<button type="button" class="btn btn-sm btn-link text-danger p-0 sig-del-btn" data-id="${escapeHTML(String(req.id))}">Remove</button>
					</div>
				</div>
			</div>`;
		})
		.join("");
}

function buildSignerOptions(existingSignerIds = new Set()) {
	const db = state.db || {};
	return Object.keys(db)
		.map((id) => db[id])
		.filter((rec) => rec && rec.id && !existingSignerIds.has(String(rec.id)))
		.sort((a, b) => String(a.name || "").localeCompare(String(b.name || "")))
		.map(
			(rec) =>
				`<option value="${escapeHTML(String(rec.id))}">${escapeHTML(String(rec.name || rec.id))} — ${escapeHTML(String(rec.position || rec.role || ""))}</option>`,
		)
		.join("");
}

async function openSignatureManager(record) {
	const Swal = await getSwal();
	let requests = await fetchSignatureRequests(record.id);

	const renderBody = () => {
		const existing = new Set(requests.map((r) => String(r.signer_employee_id)));
		return `
			<div class="text-start">
				<div class="small text-muted mb-2">${escapeHTML(String(record.filename || ""))}</div>
				<div id="sig-request-list" class="mb-3">${renderSignatureRequestRows(requests)}</div>
				<div class="border-top pt-2">
					<label class="form-label small fw-bold text-muted">Add signer</label>
					<div class="d-flex gap-2">
						<select id="sig-signer-select" class="form-select form-select-sm">
							<option value="">-- Select employee --</option>
							${buildSignerOptions(existing)}
						</select>
						<button type="button" id="sig-add-btn" class="btn btn-sm btn-primary text-nowrap">Send request</button>
					</div>
				</div>
			</div>`;
	};

	const refreshList = (container) => {
		const listEl = container.querySelector("#sig-request-list");
		if (listEl) listEl.innerHTML = renderSignatureRequestRows(requests);
		const select = container.querySelector("#sig-signer-select");
		if (select) {
			const existing = new Set(requests.map((r) => String(r.signer_employee_id)));
			select.innerHTML = `<option value="">-- Select employee --</option>${buildSignerOptions(existing)}`;
		}
	};

	await Swal.fire({
		title: "Document Signatures",
		html: renderBody(),
		width: 620,
		showConfirmButton: true,
		confirmButtonText: "Done",
		heightAuto: false,
		didOpen: () => {
			const container = Swal.getHtmlContainer();
			if (!container) return;

			container.addEventListener("click", async (event) => {
				const addBtn = event.target.closest("#sig-add-btn");
				if (addBtn) {
					const select = container.querySelector("#sig-signer-select");
					const signerId = select?.value || "";
					if (!signerId) return;
					const signer = state.db?.[signerId];
					addBtn.disabled = true;
					try {
						const created = await createSignatureRequests(record, [
							{
								signer_employee_id: signerId,
								signer_role: mapSignerRole(signer?.role),
							},
						]);
						const newRow = Array.isArray(created) ? created[0] : null;
						if (newRow) {
							requests = [...requests, newRow];
							refreshList(container);
							try {
								await requestSignatureNotification(newRow.id);
							} catch (notifyErr) {
								// Notification is best-effort; signing still works without it.
								console.warn("Signature notification failed:", notifyErr);
							}
						}
					} catch (err) {
						await notify.error(`Could not create request: ${err?.message || String(err)}`);
					} finally {
						addBtn.disabled = false;
					}
					return;
				}

				const delBtn = event.target.closest(".sig-del-btn");
				if (delBtn) {
					const id = delBtn.dataset.id;
					const req = requests.find((r) => String(r.id) === String(id));
					if (!req) return;
					try {
						await deleteSignatureRequest(req);
						requests = requests.filter((r) => String(r.id) !== String(id));
						refreshList(container);
					} catch (err) {
						await notify.error(`Could not remove request: ${err?.message || String(err)}`);
					}
					return;
				}

				const viewBtn = event.target.closest(".sig-view-btn");
				if (viewBtn) {
					const id = viewBtn.dataset.id;
					const req = requests.find((r) => String(r.id) === String(id));
					if (!req) return;
					try {
						const url = await getSignatureImageUrl(req);
						if (url) window.open(url, "_blank");
					} catch (err) {
						await notify.error(`Could not open signature: ${err?.message || String(err)}`);
					}
				}
			});
		},
	});

	await fetchHrDocumentArchive();
	renderDocumentArchive(state.hrDocumentArchive);
}

export function resetDocumentsWorkspace() {
	documentsDraft.subjectMode = "employee";
	documentsDraft.surfaceMode = "preview";
	clearTemplateDraftMode();
	documentsDraft.employeeId = "";
	documentsDraft.manualIdentity = {
		name: "",
		legal_name: "",
		position: "",
		department: "",
		place_of_birth: "",
		date_of_birth: "",
		address: "",
		nik_number: "",
		job_level: "",
	};
	documentsDraft.signerId = String(state.currentUser?.id || "");
	documentsDraft.signerRoleOverride = "";
	documentsDraft.documentType = "";
	documentsDraft.templateId = "";
	documentsDraft.fields = {};
	resetPayrollRows();
	syncTemplateEditorWithSelection(true);
	renderDocumentsWorkspace();
}

export async function renderDocumentsWorkspace() {
	const tabEl = document.getElementById("tab-documents");
	if (!tabEl) return;

	const canAccess = canAccessDocuments();
	const deniedAlert = document.getElementById("doc-access-denied");
	if (deniedAlert) deniedAlert.classList.toggle("hidden", canAccess);

	if (!canAccess) {
		const dynamicFields = document.getElementById("doc-dynamic-fields");
		const previewEl = document.getElementById("doc-preview");
		const hintEl = document.getElementById("doc-template-hint");
		const templateEditor = document.getElementById("doc-template-editor");
		const validationEl = document.getElementById("doc-validation-feedback");
		if (dynamicFields) {
			dynamicFields.innerHTML =
				'<div class="small text-muted">Access is restricted to HR and Superadmin.</div>';
		}
		if (previewEl) {
			previewEl.innerHTML =
				'<div class="documents-preview-empty">You do not have access to this workspace.</div>';
		}
		if (hintEl) hintEl.textContent = "";
		if (templateEditor) templateEditor.innerHTML = "";
		if (validationEl) validationEl.textContent = "";
		setControlsDisabled(true);
		return;
	}

	// Loading the templates redraws the form, so nothing may be typed before it ends.
	if (!templateCollectionsLoaded) {
		setControlsDisabled(true);
		await ensureHrDocumentCollectionsLoaded();
	}
	ensureTemplateDefaults();
	renderDocumentTypeOptions();
	rerenderDocumentWorkspace();
	bindSetupHandlers();
	bindArchiveHandlers();
	renderDocumentArchive(state.hrDocumentArchive);
	setControlsDisabled(false);
}
