const DOM_IDS = Object.freeze({
    records: Object.freeze({
        tableBody: 'records-table-body',
        probationContainer: 'probation-pip-content',
    }),
    dashboard: Object.freeze({
        deptModalBody: 'deptKpiModalBody',
        deptModalTabs: 'deptKpiMonthTabs',
    }),
});

const SCORE_STATUS_CLASSES = Object.freeze({
    excellent: 'bg-success',
    good: 'bg-primary',
    warning: 'bg-warning text-dark',
    poor: 'bg-danger',
});

const KPI_STATUS_CLASSES = Object.freeze({
    onTrack: SCORE_STATUS_CLASSES.excellent,
    delayed: SCORE_STATUS_CLASSES.warning,
    atRisk: SCORE_STATUS_CLASSES.poor,
});

function getScoreBandClass(score) {
    const value = Number(score) || 0;
    if (value >= 100) return SCORE_STATUS_CLASSES.excellent;
    if (value >= 75) return SCORE_STATUS_CLASSES.good;
    if (value >= 50) return SCORE_STATUS_CLASSES.warning;
    return SCORE_STATUS_CLASSES.poor;
}

function getProbationScoreBandClass(score) {
    const value = Number(score) || 0;
    if (value >= 90) return SCORE_STATUS_CLASSES.excellent;
    if (value >= 75) return SCORE_STATUS_CLASSES.good;
    if (value >= 60) return SCORE_STATUS_CLASSES.warning;
    return SCORE_STATUS_CLASSES.poor;
}

export {
    DOM_IDS,
    SCORE_STATUS_CLASSES,
    KPI_STATUS_CLASSES,
    getScoreBandClass,
    getProbationScoreBandClass,
};
