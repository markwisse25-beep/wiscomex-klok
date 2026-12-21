import { DateTime } from 'luxon';

export const DEFAULT_TIMEZONE = 'Europe/Amsterdam';
export const DEFAULT_BREAK_THRESHOLD_MIN = 330; // 5,5 uur
export const DEFAULT_BREAK_DURATION_MIN = 60; // 60 min
export const DEFAULT_WEEKLY_CONTRACT_HOURS = 40;
export const MAX_OPEN_SHIFT_MINUTES = 14 * 60; // 14 uur

export type EntryStatus = 'OPEN' | 'COMPLETED' | 'INCOMPLETE';

export interface TimeEntryRecord {
  id: number;
  user_id: number;
  work_date: string; // YYYY-MM-DD in Europe/Amsterdam
  clock_in_at: string; // ISO string
  clock_out_at: string | null;
  break_minutes: number | null;
  break_overridden: number;
  status: EntryStatus;
  note: string | null;
}

export interface CalculatedMinutes {
  grossMinutes: number;
  breakMinutes: number;
  netMinutes: number;
}

export interface DayRow {
  workDate: string; // YYYY-MM-DD
  dayLabel: string; // ma, di, wo, ...
  dateLabel: string; // 21-12
  status: 'EMPTY' | EntryStatus;
  clockInLabel: string | null; // HH:mm
  clockOutLabel: string | null; // HH:mm
  grossMinutes: number;
  breakMinutes: number;
  netMinutes: number;
  entryId: number | null;
  note: string | null;
}

export interface WeekSummary {
  weekKey: string; // e.g. 2026-W52
  isoYear: number;
  isoWeek: number;
  startDate: string;
  endDate: string;
  rows: DayRow[];
  workedDays: number;
  totalGrossMinutes: number;
  totalBreakMinutes: number;
  totalNetMinutes: number;
  contractMinutes: number;
  overtimeMinutes: number;
  saldoMinutes: number;
  incompleteCount: number;
}

export interface MonthSummary {
  monthKey: string; // YYYY-MM
  year: number;
  month: number;
  monthLabel: string; // december 2026
  rows: DayRow[];
  workedDays: number;
  totalGrossMinutes: number;
  totalBreakMinutes: number;
  totalNetMinutes: number;
  incompleteCount: number;
  completedWeeks: Array<{
    weekKey: string;
    totalNetMinutes: number;
    contractMinutes: number;
    overtimeMinutes: number;
    saldoMinutes: number;
  }>;
}

const NL_DAYS = ['', 'ma', 'di', 'wo', 'do', 'vr', 'za', 'zo'];
const NL_MONTHS = [
  '',
  'januari',
  'februari',
  'maart',
  'april',
  'mei',
  'juni',
  'juli',
  'augustus',
  'september',
  'oktober',
  'november',
  'december',
];

export function nowInTz(tz = DEFAULT_TIMEZONE, nowIso?: string): DateTime {
  if (nowIso) {
    return DateTime.fromISO(nowIso, { setZone: true }).setZone(tz);
  }
  return DateTime.now().setZone(tz);
}

export function formatMinutes(totalMinutes: number): string {
  const sign = totalMinutes < 0 ? '-' : '';
  const abs = Math.abs(Math.round(totalMinutes));
  const h = Math.floor(abs / 60);
  const m = abs % 60;
  return `${sign}${h}:${String(m).padStart(2, '0')}`;
}

export function formatMinutesVerbose(totalMinutes: number): string {
  const sign = totalMinutes < 0 ? '-' : '';
  const abs = Math.abs(Math.round(totalMinutes));
  const h = Math.floor(abs / 60);
  const m = abs % 60;
  return `${sign}${h}u ${String(m).padStart(2, '0')}m`;
}

export function formatTimeHHMM(iso: string | null, tz = DEFAULT_TIMEZONE): string | null {
  if (!iso) return null;
  const dt = DateTime.fromISO(iso, { setZone: true }).setZone(tz);
  if (!dt.isValid) return null;
  return dt.toFormat('HH:mm');
}

export function calcShiftMinutes(
  clockInIso: string,
  clockOutIso: string,
  opts: {
    breakThresholdMin?: number;
    breakDurationMin?: number;
    breakOverrideMin?: number | null;
  } = {}
): CalculatedMinutes {
  const start = DateTime.fromISO(clockInIso, { setZone: true });
  const end = DateTime.fromISO(clockOutIso, { setZone: true });
  const rawMinutes = end.diff(start, 'minutes').minutes;
  const grossMinutes = Math.max(0, Math.round(rawMinutes));

  const threshold = opts.breakThresholdMin ?? DEFAULT_BREAK_THRESHOLD_MIN;
  const defaultBreak = opts.breakDurationMin ?? DEFAULT_BREAK_DURATION_MIN;

  let breakMinutes: number;
  if (opts.breakOverrideMin !== undefined && opts.breakOverrideMin !== null) {
    breakMinutes = Math.min(grossMinutes, Math.max(0, Math.round(opts.breakOverrideMin)));
  } else if (grossMinutes > threshold) {
    breakMinutes = Math.min(grossMinutes, defaultBreak);
  } else {
    breakMinutes = 0;
  }

  const netMinutes = Math.max(0, grossMinutes - breakMinutes);
  return { grossMinutes, breakMinutes, netMinutes };
}

export function isEntryStale(
  entry: Pick<TimeEntryRecord, 'work_date' | 'clock_in_at' | 'status'>,
  now: DateTime
): boolean {
  if (entry.status !== 'OPEN') return false;
  const today = now.toISODate()!;
  if (entry.work_date < today) return true;
  const start = DateTime.fromISO(entry.clock_in_at, { setZone: true });
  const elapsedMin = now.diff(start, 'minutes').minutes;
  return elapsedMin > MAX_OPEN_SHIFT_MINUTES;
}

function buildDayRow(
  dt: DateTime,
  dayEntries: TimeEntryRecord[],
  tz: string,
  breakThresholdMin: number,
  breakDurationMin: number
): DayRow {
  const workDate = dt.toISODate()!;
  const dayLabel = NL_DAYS[dt.weekday] ?? '';
  const dateLabel = dt.toFormat('dd-MM');

  if (dayEntries.length === 0) {
    return {
      workDate,
      dayLabel,
      dateLabel,
      status: 'EMPTY',
      clockInLabel: null,
      clockOutLabel: null,
      grossMinutes: 0,
      breakMinutes: 0,
      netMinutes: 0,
      entryId: null,
      note: null,
    };
  }

  // Primary entry (sorted chronologically)
  const sorted = [...dayEntries].sort((a, b) => a.clock_in_at.localeCompare(b.clock_in_at));
  const first = sorted[0];
  const last = sorted[sorted.length - 1];

  const hasIncomplete = sorted.some((e) => e.status === 'INCOMPLETE');
  const hasOpen = sorted.some((e) => e.status === 'OPEN');

  let grossMinutes = 0;
  let breakMinutes = 0;
  let netMinutes = 0;

  for (const entry of sorted) {
    if (entry.status === 'COMPLETED' && entry.clock_out_at) {
      const calc = calcShiftMinutes(entry.clock_in_at, entry.clock_out_at, {
        breakThresholdMin,
        breakDurationMin,
        breakOverrideMin: entry.break_minutes,
      });
      grossMinutes += calc.grossMinutes;
      breakMinutes += calc.breakMinutes;
      netMinutes += calc.netMinutes;
    }
  }

  const status: DayRow['status'] = hasIncomplete
    ? 'INCOMPLETE'
    : hasOpen
      ? 'OPEN'
      : 'COMPLETED';

  const notes = sorted.map((e) => e.note).filter(Boolean).join('; ') || null;

  return {
    workDate,
    dayLabel,
    dateLabel,
    status,
    clockInLabel: formatTimeHHMM(first.clock_in_at, tz),
    clockOutLabel: last.clock_out_at ? formatTimeHHMM(last.clock_out_at, tz) : null,
    grossMinutes,
    breakMinutes,
    netMinutes,
    entryId: first.id,
    note: notes,
  };
}

export function buildWeekSummary(
  entries: TimeEntryRecord[],
  isoYear: number,
  isoWeek: number,
  opts: {
    tz?: string;
    weeklyContractHours?: number;
    breakThresholdMin?: number;
    breakDurationMin?: number;
  } = {}
): WeekSummary {
  const tz = opts.tz ?? DEFAULT_TIMEZONE;
  const weeklyContractHours = opts.weeklyContractHours ?? DEFAULT_WEEKLY_CONTRACT_HOURS;
  const breakThresholdMin = opts.breakThresholdMin ?? DEFAULT_BREAK_THRESHOLD_MIN;
  const breakDurationMin = opts.breakDurationMin ?? DEFAULT_BREAK_DURATION_MIN;

  const weekStart = DateTime.fromObject({ weekYear: isoYear, weekNumber: isoWeek, weekday: 1 }, { zone: tz });
  const weekEnd = weekStart.plus({ days: 6 });

  const byDate = new Map<string, TimeEntryRecord[]>();
  for (const e of entries) {
    const arr = byDate.get(e.work_date) ?? [];
    arr.push(e);
    byDate.set(e.work_date, arr);
  }

  const rows: DayRow[] = [];
  for (let i = 0; i < 7; i++) {
    const d = weekStart.plus({ days: i });
    const isoDate = d.toISODate()!;
    const dayEntries = byDate.get(isoDate) ?? [];
    // Always show Mon-Fri (empty row if not worked); show Sat/Sun only if there are entries
    if (d.weekday <= 5 || dayEntries.length > 0) {
      rows.push(buildDayRow(d, dayEntries, tz, breakThresholdMin, breakDurationMin));
    }
  }

  let workedDays = 0;
  let totalGrossMinutes = 0;
  let totalBreakMinutes = 0;
  let totalNetMinutes = 0;
  let incompleteCount = 0;

  for (const row of rows) {
    if (row.grossMinutes > 0 || row.status === 'COMPLETED') {
      workedDays += 1;
      totalGrossMinutes += row.grossMinutes;
      totalBreakMinutes += row.breakMinutes;
      totalNetMinutes += row.netMinutes;
    }
    if (row.status === 'INCOMPLETE') {
      incompleteCount += 1;
    }
  }

  const contractMinutes = Math.round(weeklyContractHours * 60);
  const saldoMinutes = totalNetMinutes - contractMinutes;
  const overtimeMinutes = Math.max(0, saldoMinutes);

  return {
    weekKey: `${isoYear}-W${String(isoWeek).padStart(2, '0')}`,
    isoYear,
    isoWeek,
    startDate: weekStart.toISODate()!,
    endDate: weekEnd.toISODate()!,
    rows,
    workedDays,
    totalGrossMinutes,
    totalBreakMinutes,
    totalNetMinutes,
    contractMinutes,
    overtimeMinutes,
    saldoMinutes,
    incompleteCount,
  };
}

export function buildMonthSummary(
  entries: TimeEntryRecord[],
  year: number,
  month: number,
  opts: {
    tz?: string;
    weeklyContractHours?: number;
    breakThresholdMin?: number;
    breakDurationMin?: number;
  } = {}
): MonthSummary {
  const tz = opts.tz ?? DEFAULT_TIMEZONE;
  const weeklyContractHours = opts.weeklyContractHours ?? DEFAULT_WEEKLY_CONTRACT_HOURS;
  const breakThresholdMin = opts.breakThresholdMin ?? DEFAULT_BREAK_THRESHOLD_MIN;
  const breakDurationMin = opts.breakDurationMin ?? DEFAULT_BREAK_DURATION_MIN;

  const firstDay = DateTime.fromObject({ year, month, day: 1 }, { zone: tz });
  const daysInMonth = firstDay.daysInMonth ?? 30;

  const byDate = new Map<string, TimeEntryRecord[]>();
  for (const e of entries) {
    const arr = byDate.get(e.work_date) ?? [];
    arr.push(e);
    byDate.set(e.work_date, arr);
  }

  const rows: DayRow[] = [];
  const sundaysInMonth: DateTime[] = [];

  for (let day = 1; day <= daysInMonth; day++) {
    const d = DateTime.fromObject({ year, month, day }, { zone: tz });
    const isoDate = d.toISODate()!;
    const dayEntries = byDate.get(isoDate) ?? [];
    if (d.weekday <= 5 || dayEntries.length > 0) {
      rows.push(buildDayRow(d, dayEntries, tz, breakThresholdMin, breakDurationMin));
    }
    if (d.weekday === 7) {
      sundaysInMonth.push(d);
    }
  }

  let workedDays = 0;
  let totalGrossMinutes = 0;
  let totalBreakMinutes = 0;
  let totalNetMinutes = 0;
  let incompleteCount = 0;

  for (const row of rows) {
    if (row.grossMinutes > 0 || row.status === 'COMPLETED') {
      workedDays += 1;
      totalGrossMinutes += row.grossMinutes;
      totalBreakMinutes += row.breakMinutes;
      totalNetMinutes += row.netMinutes;
    }
    if (row.status === 'INCOMPLETE') {
      incompleteCount += 1;
    }
  }

  // ISO weeks whose Sunday falls in this calendar month (avoids double counting boundary weeks across months)
  const completedWeeks = sundaysInMonth.map((sunday) => {
    const ws = buildWeekSummary(entries, sunday.weekYear, sunday.weekNumber, {
      tz,
      weeklyContractHours,
      breakThresholdMin,
      breakDurationMin,
    });
    return {
      weekKey: ws.weekKey,
      totalNetMinutes: ws.totalNetMinutes,
      contractMinutes: ws.contractMinutes,
      overtimeMinutes: ws.overtimeMinutes,
      saldoMinutes: ws.saldoMinutes,
    };
  });

  const monthKey = `${year}-${String(month).padStart(2, '0')}`;
  const monthLabel = `${NL_MONTHS[month] ?? month} ${year}`;

  return {
    monthKey,
    year,
    month,
    monthLabel,
    rows,
    workedDays,
    totalGrossMinutes,
    totalBreakMinutes,
    totalNetMinutes,
    incompleteCount,
    completedWeeks,
  };
}
