import { DateTime } from 'luxon';

export const DEFAULT_TIMEZONE = 'Europe/Amsterdam';
export const DEFAULT_BREAK_THRESHOLD_MIN = 330; // 5u30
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

export interface DayShiftItem {
  id: number;
  clockInLabel: string | null;
  clockOutLabel: string | null;
  status: EntryStatus;
  grossMinutes: number;
}

export interface DayRow {
  workDate: string; // YYYY-MM-DD
  dayLabel: string; // ma, di, wo, ...
  dateLabel: string; // 21-12
  status: 'EMPTY' | EntryStatus;
  clockInLabel: string | null; // HH:mm
  clockOutLabel: string | null; // HH:mm
  shiftSummary: string | null; // e.g. "08:00-17:00, 19:00-21:00" when 2+ shifts
  shiftCount: number;
  shifts: DayShiftItem[];
  grossMinutes: number;
  breakMinutes: number;
  netMinutes: number;
  entryId: number | null;
  note: string | null;
}

export interface WeekSummary {
  weekKey: string;
  isoYear: number;
  isoWeek: number;
  startDate: string;
  endDate: string;
  rows: DayRow[];
  workedDays: number;
  totalGrossMinutes: number;
  totalBreakMinutes: number;
  totalNetMinutes: number;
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

export function formatTimeHHMM(iso: string | null, tz = DEFAULT_TIMEZONE): string | null {
  if (!iso) return null;
  const dt = DateTime.fromISO(iso, { setZone: true }).setZone(tz);
  if (!dt.isValid) return null;
  return dt.toFormat('HH:mm');
}

export function calcGrossMinutes(clockInIso: string, clockOutIso: string): number {
  const start = DateTime.fromISO(clockInIso, { setZone: true });
  const end = DateTime.fromISO(clockOutIso, { setZone: true });
  return Math.max(0, Math.round(end.diff(start, 'minutes').minutes));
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
  const grossMinutes = calcGrossMinutes(clockInIso, clockOutIso);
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

  return {
    grossMinutes,
    breakMinutes,
    netMinutes: Math.max(0, grossMinutes - breakMinutes),
  };
}

/**
 * Day-level & multi-shift break calculation:
 * - Any single continuous shift > threshold (5u30) keeps its automatic 60 min break
 *   (so 08:00–17:00 + 19:00–21:00 = 8:00 + 2:00 = 10:00 net, NOT 11:00!).
 * - If no single shift exceeded 5u30, but combined day gross > 5u30, clocked-out gaps
 *   between shifts count as break already taken:
 *   - 08:00–12:00 + 12:01–17:00 (accidental click): 539 gross, 1m gap -> 59m break -> 8:00 net.
 *   - 08:00–12:00 + 13:00–17:00 (real lunch): 480 gross, 60m gap -> 0m extra break -> 8:00 net.
 *   - 08:00–12:00 + 18:00–20:00 (morning + evening): 360 gross, 360m gap -> 0m break -> 6:00 net.
 */
export function calcDayMinutes(
  completedShifts: Array<Pick<TimeEntryRecord, 'clock_in_at' | 'clock_out_at' | 'break_minutes' | 'break_overridden'>>,
  opts: {
    breakThresholdMin?: number;
    breakDurationMin?: number;
  } = {}
): CalculatedMinutes {
  const valid = completedShifts
    .filter((s) => Boolean(s.clock_out_at))
    .sort((a, b) => a.clock_in_at.localeCompare(b.clock_in_at));

  if (valid.length === 0) {
    return { grossMinutes: 0, breakMinutes: 0, netMinutes: 0 };
  }

  const threshold = opts.breakThresholdMin ?? DEFAULT_BREAK_THRESHOLD_MIN;
  const defaultBreak = opts.breakDurationMin ?? DEFAULT_BREAK_DURATION_MIN;

  let totalGross = 0;
  let gapMinutes = 0;
  let explicitOverrideSum = 0;
  let hasExplicitOverride = false;
  let longShiftBreakSum = 0;

  for (let i = 0; i < valid.length; i++) {
    const cur = valid[i];
    const shiftGross = calcGrossMinutes(cur.clock_in_at, cur.clock_out_at!);
    totalGross += shiftGross;
    if (cur.break_overridden && cur.break_minutes !== null) {
      hasExplicitOverride = true;
      explicitOverrideSum += Math.max(0, Math.round(cur.break_minutes));
    } else if (shiftGross > threshold) {
      longShiftBreakSum += Math.min(shiftGross, defaultBreak);
    }
    if (i > 0) {
      const prevEnd = DateTime.fromISO(valid[i - 1].clock_out_at!, { setZone: true });
      const curStart = DateTime.fromISO(cur.clock_in_at, { setZone: true });
      const gap = Math.round(curStart.diff(prevEnd, 'minutes').minutes);
      if (gap > 0) gapMinutes += gap;
    }
  }

  let breakMinutes: number;
  if (hasExplicitOverride) {
    breakMinutes = Math.min(totalGross, explicitOverrideSum);
  } else if (longShiftBreakSum > 0) {
    breakMinutes = Math.min(totalGross, longShiftBreakSum);
  } else if (totalGross > threshold) {
    const remainingAutoBreak = Math.max(0, defaultBreak - gapMinutes);
    breakMinutes = Math.min(totalGross, remainingAutoBreak);
  } else {
    breakMinutes = 0;
  }

  return {
    grossMinutes: totalGross,
    breakMinutes,
    netMinutes: Math.max(0, totalGross - breakMinutes),
  };
}

export function isEntryStale(
  entry: Pick<TimeEntryRecord, 'work_date' | 'clock_in_at' | 'status'>,
  now: DateTime
): boolean {
  if (entry.status !== 'OPEN') return false;
  const today = now.toISODate()!;
  if (entry.work_date < today) return true;
  const start = DateTime.fromISO(entry.clock_in_at, { setZone: true });
  return now.diff(start, 'minutes').minutes > MAX_OPEN_SHIFT_MINUTES;
}

export function buildDayRow(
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
      shiftSummary: null,
      shiftCount: 0,
      shifts: [],
      grossMinutes: 0,
      breakMinutes: 0,
      netMinutes: 0,
      entryId: null,
      note: null,
    };
  }

  const sorted = [...dayEntries].sort((a, b) => a.clock_in_at.localeCompare(b.clock_in_at));
  const first = sorted[0];
  const last = sorted[sorted.length - 1];

  const completed = sorted.filter((e) => e.status === 'COMPLETED' && e.clock_out_at);
  const calc = calcDayMinutes(completed, { breakThresholdMin, breakDurationMin });

  const hasIncomplete = sorted.some((e) => e.status === 'INCOMPLETE');
  const hasOpen = sorted.some((e) => e.status === 'OPEN');

  const status: DayRow['status'] = hasIncomplete ? 'INCOMPLETE' : hasOpen ? 'OPEN' : 'COMPLETED';
  const notes = sorted.map((e) => e.note).filter(Boolean).join('; ') || null;
  const shifts: DayShiftItem[] = sorted.map((e) => ({
    id: e.id,
    clockInLabel: formatTimeHHMM(e.clock_in_at, tz),
    clockOutLabel: e.clock_out_at ? formatTimeHHMM(e.clock_out_at, tz) : null,
    status: e.status,
    grossMinutes: e.clock_out_at ? calcGrossMinutes(e.clock_in_at, e.clock_out_at) : 0,
  }));
  const shiftSummary =
    shifts.length > 1
      ? shifts.map((s) => `${s.clockInLabel ?? '?'}-${s.clockOutLabel ?? (s.status === 'OPEN' ? 'open' : '?')}`).join(', ')
      : null;

  return {
    workDate,
    dayLabel,
    dateLabel,
    status,
    clockInLabel: formatTimeHHMM(first.clock_in_at, tz),
    clockOutLabel: last.clock_out_at ? formatTimeHHMM(last.clock_out_at, tz) : null,
    shiftSummary,
    shiftCount: sorted.length,
    shifts,
    grossMinutes: calc.grossMinutes,
    breakMinutes: calc.breakMinutes,
    netMinutes: calc.netMinutes,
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
    breakThresholdMin?: number;
    breakDurationMin?: number;
  } = {}
): WeekSummary {
  const tz = opts.tz ?? DEFAULT_TIMEZONE;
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
    const dayEntries = byDate.get(d.toISODate()!) ?? [];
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
    incompleteCount,
  };
}

export function buildMonthSummary(
  entries: TimeEntryRecord[],
  year: number,
  month: number,
  opts: {
    tz?: string;
    breakThresholdMin?: number;
    breakDurationMin?: number;
  } = {}
): MonthSummary {
  const tz = opts.tz ?? DEFAULT_TIMEZONE;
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
  for (let day = 1; day <= daysInMonth; day++) {
    const d = DateTime.fromObject({ year, month, day }, { zone: tz });
    const dayEntries = byDate.get(d.toISODate()!) ?? [];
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
  };
}
