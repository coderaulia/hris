// Pure date, schedule and payroll aggregation logic. No backend or DOM imports.
// Dates are 'YYYY-MM-DD' strings in Asia/Jakarta (UTC+7, no daylight saving).

export const DEFAULT_SHIFT = Object.freeze({
    name: 'Default',
    start_time: '08:00',
    end_time: '17:00',
    break_minutes: 60,
    grace_minutes: 15,
});

const JAKARTA_OFFSET_MS = 7 * 3600 * 1000;
const DAY_MS = 86400 * 1000;
// A clock-out later than this after the clock-in does not belong to it.
const MAX_SESSION_MS = 20 * 3600 * 1000;

export function jakartaDate(value = Date.now()) {
    return new Date(new Date(value).getTime() + JAKARTA_OFFSET_MS).toISOString().slice(0, 10);
}

export function jakartaInstant(date, time = '00:00') {
    return new Date(`${date}T${String(time).slice(0, 5)}:00+07:00`);
}

export function addDays(date, days) {
    return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

export function dateRange(from, to) {
    const dates = [];
    for (let d = from; d <= to; d = addDays(d, 1)) dates.push(d);
    return dates;
}

export function isWeekend(date) {
    const day = new Date(`${date}T00:00:00Z`).getUTCDay();
    return day === 0 || day === 6;
}

export function weekStart(date) {
    const day = new Date(`${date}T00:00:00Z`).getUTCDay();
    return addDays(date, -((day + 6) % 7));
}

// Minutes between two 'HH:MM' times; an end at or before the start is next day.
export function spanMinutes(start, end) {
    const toMin = (t) => {
        const [h, m] = String(t).split(':').map(Number);
        return h * 60 + m;
    };
    return (toMin(end) - toMin(start) + 1440) % 1440;
}

/**
 * Returns (employeeId, date) => shift, or null when the day is a rest day.
 * Holidays are always rest days; otherwise an assignment wins, and without one
 * Monday to Friday follow the shift marked as default, else DEFAULT_SHIFT.
 */
export function createScheduleResolver({ shifts = [], assignments = [], holidays = [] } = {}) {
    const shiftById = new Map(shifts.map((s) => [s.id, s]));
    const assigned = new Map(assignments.map((a) => [`${a.employee_id}|${a.work_date}`, a.shift_id]));
    const holidaySet = new Set(holidays.map((h) => h.holiday_date));
    const fallback = shifts.find((s) => s.is_default && s.active !== false) || DEFAULT_SHIFT;
    return (employeeId, date) => {
        if (holidaySet.has(date)) return null;
        const shiftId = assigned.get(`${employeeId}|${date}`);
        if (shiftId) return shiftById.get(shiftId) || fallback;
        return isWeekend(date) ? null : fallback;
    };
}

/**
 * Map of punch id -> minutes late, for the first clock-in of each scheduled day
 * past the grace period. Days with approved leave are not flagged.
 */
export function lateArrivals({ punches = [], leaves = [], ...schedule }) {
    const scheduleFor = createScheduleResolver(schedule);
    const first = new Map();
    for (const punch of punches) {
        if (punch.event_type !== 'clock_in') continue;
        const key = `${punch.employee_id}|${jakartaDate(punch.event_time)}`;
        const seen = first.get(key);
        if (!seen || Date.parse(punch.event_time) < Date.parse(seen.event_time)) first.set(key, punch);
    }
    const late = new Map();
    for (const [key, punch] of first) {
        const [id, date] = key.split('|');
        const shift = scheduleFor(id, date);
        if (!shift || leaves.some((l) => l.employee_id === id && date >= l.start_date && date <= l.end_date)) continue;
        const minutes = Math.floor((Date.parse(punch.event_time) - jakartaInstant(date, shift.start_time)) / 60000);
        if (minutes > shift.grace_minutes) late.set(punch.id, minutes);
    }
    return late;
}

// Pair punches into sessions, grouped by the Jakarta date of the clock-in.
function sessionsByDate(punches) {
    const sorted = punches
        .map((p) => ({ type: p.event_type, at: Date.parse(p.event_time) }))
        .sort((a, b) => a.at - b.at);
    const days = new Map();
    let open = null;
    for (const punch of sorted) {
        if (punch.type === 'clock_in') {
            if (open && punch.at - open.in <= MAX_SESSION_MS) continue; // repeated clock-in
            open = { in: punch.at, out: null };
            const date = jakartaDate(punch.at);
            if (!days.has(date)) days.set(date, []);
            days.get(date).push(open);
        } else if (open && punch.at - open.in <= MAX_SESSION_MS) {
            open.out = punch.at;
            open = null;
        }
    }
    return days;
}

function groupBy(rows, key) {
    const map = new Map();
    for (const row of rows) {
        if (!map.has(row[key])) map.set(row[key], []);
        map.get(row[key]).push(row);
    }
    return map;
}

const round2 = (n) => Math.round(n * 100) / 100;

function leaveBucket(leaveType) {
    if (leaveType?.code === 'sakit') return 'sick';
    return leaveType?.is_paid ? 'paid' : 'unpaid';
}

/**
 * One row per employee for [from, to]. `today` is the current Jakarta date:
 * that day and later are never absent or missing a clock-out.
 */
export function buildPayrollRows({
    from, to, today,
    employees = [], punches = [], leaves = [], shifts = [], assignments = [],
    overtime = [], holidays = [],
}) {
    const scheduleFor = createScheduleResolver({ shifts, assignments, holidays });
    const punchesBy = groupBy(punches, 'employee_id');
    const leavesBy = groupBy(leaves, 'employee_id');
    const overtimeBy = groupBy(overtime.filter((o) => o.status === 'approved'), 'employee_id');

    return employees.map((employee) => {
        const id = employee.id;
        const joined = String(employee.join_date || '').slice(0, 10);
        const start = joined > from ? joined : from;
        if (start > to) return null;
        const dates = dateRange(start, to);
        const sessions = sessionsByDate(punchesBy.get(id) || []);

        const totals = { paid: 0, unpaid: 0, sick: 0 };
        const leaveOn = new Map(); // date -> fraction of the day on leave
        for (const leave of leavesBy.get(id) || []) {
            const perDay = leave.half_day ? 0.5 : 1;
            let left = leave.half_day ? 0.5 : Number(leave.days_count) || 0;
            for (const date of dates) {
                if (left <= 0) break;
                if (date < leave.start_date || date > leave.end_date || !scheduleFor(id, date)) continue;
                const part = Math.min(perDay, left);
                left -= part;
                totals[leaveBucket(leave.leave_types)] += part;
                leaveOn.set(date, Math.min(1, (leaveOn.get(date) || 0) + part));
            }
        }

        let scheduled = 0;
        let present = 0;
        let lateCount = 0;
        let lateMinutes = 0;
        let missingOut = 0;
        let absent = 0;
        let workedMs = 0;
        for (const date of dates) {
            const shift = scheduleFor(id, date);
            const day = sessions.get(date);
            if (shift) scheduled += 1;
            if (day) {
                present += 1;
                const closed = day.filter((s) => s.out !== null);
                if (date < today && day[day.length - 1].out === null) missingOut += 1;
                let ms = closed.reduce((sum, s) => sum + (s.out - s.in), 0);
                // A single long session includes the break; split sessions already exclude it.
                if (closed.length === 1 && ms > 4 * 3600 * 1000) {
                    ms -= (shift || DEFAULT_SHIFT).break_minutes * 60000;
                }
                workedMs += ms;
                if (shift && !leaveOn.has(date)) {
                    const late = Math.floor((day[0].in - jakartaInstant(date, shift.start_time)) / 60000);
                    if (late > shift.grace_minutes) {
                        lateCount += 1;
                        lateMinutes += late;
                    }
                }
            } else if (shift && date < today) {
                absent += 1 - (leaveOn.get(date) || 0);
            }
        }

        let weekdayMinutes = 0;
        let restMinutes = 0;
        for (const ot of overtimeBy.get(id) || []) {
            if (ot.work_date < start || ot.work_date > to) continue;
            const minutes = Number(ot.planned_minutes) || spanMinutes(ot.start_time, ot.end_time);
            if (scheduleFor(id, ot.work_date)) weekdayMinutes += minutes;
            else restMinutes += minutes;
        }

        return {
            employee_id: id,
            name: employee.name || id,
            department: employee.department || '',
            position: employee.position || '',
            scheduled_days: scheduled,
            days_present: present,
            late_count: lateCount,
            late_minutes: lateMinutes,
            missing_clock_outs: missingOut,
            absent_days: round2(absent),
            paid_leave_days: round2(totals.paid),
            unpaid_leave_days: round2(totals.unpaid),
            sick_days: round2(totals.sick),
            worked_hours: round2(workedMs / 3600000),
            overtime_weekday_hours: round2(weekdayMinutes / 60),
            overtime_rest_day_hours: round2(restMinutes / 60),
        };
    }).filter(Boolean);
}

/**
 * PP 35/2021: overtime on working days is limited to 4 hours a day and 18 hours
 * a week. Rest days are excluded. `requests` are one employee's pending or
 * approved rows including the one being checked.
 */
export function overtimeLimitWarnings({ date, requests = [], isRestDay }) {
    if (isRestDay(date)) return [];
    const monday = weekStart(date);
    const sunday = addDays(monday, 6);
    let day = 0;
    let week = 0;
    for (const r of requests) {
        if (r.work_date < monday || r.work_date > sunday || isRestDay(r.work_date)) continue;
        const minutes = Number(r.planned_minutes) || spanMinutes(r.start_time, r.end_time);
        week += minutes;
        if (r.work_date === date) day += minutes;
    }
    const warnings = [];
    if (day > 240) warnings.push(`${round2(day / 60)} h on this day, above the 4 h limit`);
    if (week > 1080) warnings.push(`${round2(week / 60)} h this week, above the 18 h limit`);
    return warnings;
}

// Stop spreadsheet programs from treating text as a formula.
export function guardCell(value) {
    return typeof value === 'string' && /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
}
