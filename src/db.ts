import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createClient, type Client, type InValue, type ResultSet } from '@libsql/client';
import { DateTime } from 'luxon';
import {
  DEFAULT_BREAK_DURATION_MIN,
  DEFAULT_BREAK_THRESHOLD_MIN,
  DEFAULT_WEEKLY_CONTRACT_HOURS,
  EntryStatus,
  MAX_OPEN_SHIFT_MINUTES,
  TimeEntryRecord,
  calcDayMinutes,
  calcShiftMinutes,
  nowInTz,
} from './time-calc.js';
import type { AppConfig } from './config.js';

export interface EmployeeRecord {
  id: number;
  name: string;
  email: string;
  token: string;
  weekly_hours: number;
  break_threshold_min: number;
  break_duration_min: number;
  reminder_time: string;
  active: number;
  created_at: string;
}

export interface PushSubRecord {
  id: number;
  user_id: number;
  endpoint: string;
  p256dh: string;
  auth: string;
  created_at: string;
}

export type ReportStatus = 'PENDING' | 'SENT' | 'FAILED' | 'OUTBOX' | 'TEST';

export interface ReportRunRecord {
  id: number;
  period_type: 'MONTH';
  period_key: string;
  status: ReportStatus;
  recipient: string;
  pdf_sha256: string | null;
  attempts: number;
  last_error: string | null;
  sent_at: string | null;
}

function slugifyName(name: string): string {
  const clean = name
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 20);
  return clean || 'medewerker';
}

export function generateEmployeeToken(name: string): string {
  return `${slugifyName(name)}-${crypto.randomBytes(6).toString('hex')}`;
}

function toPlainRows<T>(res: ResultSet): T[] {
  return res.rows.map((row) => {
    const obj: Record<string, unknown> = {};
    for (const col of res.columns) {
      obj[col] = row[col];
    }
    return obj as T;
  });
}

function parseHHMM(raw: string): { hour: number; minute: number } {
  const match = /^(\d{1,2}):(\d{2})$/.exec(raw.trim());
  if (!match) throw new Error('Gebruik tijdformaat UU:MM (bijv. 08:00)');
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) {
    throw new Error('Ongeldige tijd');
  }
  return { hour, minute };
}

export class KlokDb {
  public readonly client: Client;
  public readonly timezone: string;
  private readonly isLocalFile: boolean;

  constructor(
    dbPathOrOpts: string | { dbPath: string; tursoUrl?: string; tursoAuthToken?: string; requireRemoteDb?: boolean },
    timezone = 'Europe/Amsterdam'
  ) {
    this.timezone = timezone;
    const opts = typeof dbPathOrOpts === 'string' ? { dbPath: dbPathOrOpts } : dbPathOrOpts;

    if (opts.requireRemoteDb && !opts.tursoUrl) {
      throw new Error('TURSO_DATABASE_URL ontbreekt in productieomgeving (voorkomt dataverlies bij herstart).');
    }

    if (opts.tursoUrl) {
      this.isLocalFile = false;
      this.client = createClient({
        url: opts.tursoUrl,
        authToken: opts.tursoAuthToken || undefined,
      });
    } else {
      this.isLocalFile = true;
      fs.mkdirSync(path.dirname(opts.dbPath), { recursive: true });
      this.client = createClient({ url: `file:${opts.dbPath}` });
    }
  }

  public async init(): Promise<void> {
    if (this.isLocalFile) {
      await this.client.execute('PRAGMA journal_mode = WAL');
    }
    await this.client.execute('PRAGMA foreign_keys = ON');
    await this.client.executeMultiple(`
      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS employees (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        email TEXT NOT NULL DEFAULT '',
        token TEXT NOT NULL UNIQUE,
        weekly_hours REAL NOT NULL DEFAULT ${DEFAULT_WEEKLY_CONTRACT_HOURS},
        break_threshold_min INTEGER NOT NULL DEFAULT ${DEFAULT_BREAK_THRESHOLD_MIN},
        break_duration_min INTEGER NOT NULL DEFAULT ${DEFAULT_BREAK_DURATION_MIN},
        reminder_time TEXT NOT NULL DEFAULT '08:05',
        active INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS time_entries (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
        work_date TEXT NOT NULL,
        clock_in_at TEXT NOT NULL,
        clock_out_at TEXT,
        break_minutes INTEGER,
        break_overridden INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL CHECK(status IN ('OPEN','COMPLETED','INCOMPLETE')),
        note TEXT
      );

      CREATE UNIQUE INDEX IF NOT EXISTS idx_time_entries_one_open
        ON time_entries(user_id)
        WHERE status = 'OPEN';

      CREATE INDEX IF NOT EXISTS idx_time_entries_user_date
        ON time_entries(user_id, work_date);

      CREATE TABLE IF NOT EXISTS push_subscriptions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
        endpoint TEXT NOT NULL UNIQUE,
        p256dh TEXT NOT NULL,
        auth TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS notification_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
        work_date TEXT NOT NULL,
        kind TEXT NOT NULL,
        channel TEXT NOT NULL,
        sent_at TEXT NOT NULL,
        UNIQUE(user_id, work_date, kind)
      );

      CREATE TABLE IF NOT EXISTS report_runs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        period_type TEXT NOT NULL,
        period_key TEXT NOT NULL,
        status TEXT NOT NULL,
        recipient TEXT NOT NULL,
        pdf_sha256 TEXT,
        attempts INTEGER NOT NULL DEFAULT 0,
        last_error TEXT,
        sent_at TEXT,
        UNIQUE(period_type, period_key)
      );
    `);
  }

  private async queryAll<T>(sql: string, args: InValue[] = []): Promise<T[]> {
    const res = await this.client.execute({ sql, args });
    return toPlainRows<T>(res);
  }

  private async queryOne<T>(sql: string, args: InValue[] = []): Promise<T | null> {
    const rows = await this.queryAll<T>(sql, args);
    return rows[0] ?? null;
  }

  public async initDefaults(config: AppConfig): Promise<{ adminToken: string; seededEmployees: EmployeeRecord[] }> {
    await this.init();

    let adminToken = config.adminToken || (await this.getSetting('admin_token')) || '';
    if (!adminToken) {
      adminToken = `admin-${crypto.randomBytes(10).toString('hex')}`;
      await this.setSetting('admin_token', adminToken);
    } else if (config.adminToken) {
      if (config.adminToken.includes('/')) {
        throw new Error('ADMIN_TOKEN mag geen "/" bevatten (kies een hex-code of letters/cijfers).');
      }
      await this.setSetting('admin_token', config.adminToken);
    }

    if ((await this.getSetting('auto_email_enabled')) === null) {
      await this.setSetting('auto_email_enabled', config.autoEmailEnabled ? 'true' : 'false');
    }
    if ((await this.getSetting('rinus_email')) === null && config.rinusEmail) {
      await this.setSetting('rinus_email', config.rinusEmail);
    }

    const countRow = await this.queryOne<{ c: number }>('SELECT COUNT(*) as c FROM employees');
    const existingCount = Number(countRow?.c ?? 0);

    const seededEmployees: EmployeeRecord[] = [];
    if (existingCount === 0) {
      for (const emp of config.seedEmployees) {
        seededEmployees.push(await this.createEmployee({ name: emp.name, email: emp.email }));
      }
    }
    return { adminToken, seededEmployees };
  }

  public async getSetting(key: string): Promise<string | null> {
    const row = await this.queryOne<{ value: string }>('SELECT value FROM settings WHERE key = ?', [key]);
    return row ? row.value : null;
  }

  public async setSetting(key: string, value: string): Promise<void> {
    await this.client.execute({
      sql: 'INSERT INTO settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      args: [key, value],
    });
  }

  public async createEmployee(input: {
    name: string;
    email?: string;
    token?: string;
    weeklyHours?: number;
    breakThresholdMin?: number;
    breakDurationMin?: number;
    reminderTime?: string;
  }): Promise<EmployeeRecord> {
    const token = input.token || generateEmployeeToken(input.name);
    const createdAt = nowInTz(this.timezone).toISO()!;
    const res = await this.client.execute({
      sql: `INSERT INTO employees(name, email, token, weekly_hours, break_threshold_min, break_duration_min, reminder_time, active, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)`,
      args: [
        input.name.trim(),
        (input.email ?? '').trim(),
        token,
        input.weeklyHours ?? DEFAULT_WEEKLY_CONTRACT_HOURS,
        input.breakThresholdMin ?? DEFAULT_BREAK_THRESHOLD_MIN,
        input.breakDurationMin ?? DEFAULT_BREAK_DURATION_MIN,
        input.reminderTime ?? '08:05',
        createdAt,
      ],
    });
    return (await this.getEmployeeById(Number(res.lastInsertRowid)))!;
  }

  public async listEmployees(onlyActive = true): Promise<EmployeeRecord[]> {
    const sql = onlyActive
      ? 'SELECT * FROM employees WHERE active = 1 ORDER BY id ASC'
      : 'SELECT * FROM employees ORDER BY id ASC';
    return this.queryAll<EmployeeRecord>(sql);
  }

  public async getEmployeeById(id: number): Promise<EmployeeRecord | null> {
    return this.queryOne<EmployeeRecord>('SELECT * FROM employees WHERE id = ?', [id]);
  }

  public async getEmployeeByToken(token: string): Promise<EmployeeRecord | null> {
    return this.queryOne<EmployeeRecord>('SELECT * FROM employees WHERE token = ? AND active = 1', [token]);
  }

  /** Single SQL UPDATE instead of N+1 JS loop */
  public async sweepStaleEntries(nowIso?: string): Promise<number> {
    const now = nowInTz(this.timezone, nowIso);
    const today = now.toISODate()!;
    const cutoffIso = now.minus({ minutes: MAX_OPEN_SHIFT_MINUTES }).toUTC().toISO()!;
    const res = await this.client.execute({
      sql: `UPDATE time_entries
            SET status = 'INCOMPLETE'
            WHERE status = 'OPEN'
              AND (work_date < ? OR datetime(clock_in_at) < datetime(?))`,
      args: [today, cutoffIso],
    });
    return res.rowsAffected;
  }

  public async getOpenEntry(userId: number): Promise<TimeEntryRecord | null> {
    return this.queryOne<TimeEntryRecord>(
      "SELECT * FROM time_entries WHERE user_id = ? AND status = 'OPEN' LIMIT 1",
      [userId]
    );
  }

  public async getEntriesForRange(userId: number, startDate: string, endDate: string): Promise<TimeEntryRecord[]> {
    return this.queryAll<TimeEntryRecord>(
      'SELECT * FROM time_entries WHERE user_id = ? AND work_date >= ? AND work_date <= ? ORDER BY clock_in_at ASC',
      [userId, startDate, endDate]
    );
  }

  public async getAllEntriesForRange(startDate: string, endDate: string): Promise<TimeEntryRecord[]> {
    return this.queryAll<TimeEntryRecord>(
      'SELECT * FROM time_entries WHERE work_date >= ? AND work_date <= ? ORDER BY clock_in_at ASC',
      [startDate, endDate]
    );
  }

  public async getEntriesForDate(userId: number, workDate: string): Promise<TimeEntryRecord[]> {
    return this.queryAll<TimeEntryRecord>(
      'SELECT * FROM time_entries WHERE user_id = ? AND work_date = ? ORDER BY clock_in_at ASC',
      [userId, workDate]
    );
  }

  public async getIncompleteEntries(userId: number): Promise<TimeEntryRecord[]> {
    return this.queryAll<TimeEntryRecord>(
      "SELECT * FROM time_entries WHERE user_id = ? AND status = 'INCOMPLETE' ORDER BY work_date DESC",
      [userId]
    );
  }

  /** Batched employee state fetch: 1 Turso roundtrip instead of 7! */
  public async getEmployeeStateBundle(
    userId: number,
    rangeStart: string,
    rangeEnd: string,
    nowIso?: string
  ): Promise<{
    entries: TimeEntryRecord[];
    incompleteEntries: TimeEntryRecord[];
    pushEndpoints: string[];
  }> {
    const now = nowInTz(this.timezone, nowIso);
    const today = now.toISODate()!;
    const cutoffIso = now.minus({ minutes: MAX_OPEN_SHIFT_MINUTES }).toUTC().toISO()!;

    const results = await this.client.batch(
      [
        {
          sql: `UPDATE time_entries SET status = 'INCOMPLETE'
                WHERE user_id = ? AND status = 'OPEN' AND (work_date < ? OR datetime(clock_in_at) < datetime(?))`,
          args: [userId, today, cutoffIso],
        },
        {
          sql: 'SELECT * FROM time_entries WHERE user_id = ? AND work_date >= ? AND work_date <= ? ORDER BY clock_in_at ASC',
          args: [userId, rangeStart, rangeEnd],
        },
        {
          sql: "SELECT * FROM time_entries WHERE user_id = ? AND status = 'INCOMPLETE' ORDER BY work_date DESC",
          args: [userId],
        },
        {
          sql: 'SELECT endpoint FROM push_subscriptions WHERE user_id = ?',
          args: [userId],
        },
      ],
      'write'
    );

    return {
      entries: toPlainRows<TimeEntryRecord>(results[1]),
      incompleteEntries: toPlainRows<TimeEntryRecord>(results[2]),
      pushEndpoints: toPlainRows<{ endpoint: string }>(results[3]).map((r) => r.endpoint),
    };
  }

  /** Batched admin overview fetch: 1 Turso roundtrip regardless of employee count! */
  public async getAdminOverviewBundle(
    weekStart: string,
    weekEnd: string,
    nowIso?: string
  ): Promise<{
    employees: EmployeeRecord[];
    weekEntries: TimeEntryRecord[];
    openEntries: TimeEntryRecord[];
    pushCounts: Map<number, number>;
    settings: Map<string, string>;
    reportRuns: ReportRunRecord[];
  }> {
    const now = nowInTz(this.timezone, nowIso);
    const today = now.toISODate()!;
    const cutoffIso = now.minus({ minutes: MAX_OPEN_SHIFT_MINUTES }).toUTC().toISO()!;

    const results = await this.client.batch(
      [
        {
          sql: `UPDATE time_entries SET status = 'INCOMPLETE'
                WHERE status = 'OPEN' AND (work_date < ? OR datetime(clock_in_at) < datetime(?))`,
          args: [today, cutoffIso],
        },
        { sql: 'SELECT * FROM employees WHERE active = 1 ORDER BY id ASC', args: [] },
        {
          sql: 'SELECT * FROM time_entries WHERE work_date >= ? AND work_date <= ? ORDER BY clock_in_at ASC',
          args: [weekStart, weekEnd],
        },
        { sql: "SELECT * FROM time_entries WHERE status = 'OPEN'", args: [] },
        { sql: 'SELECT user_id, COUNT(*) as c FROM push_subscriptions GROUP BY user_id', args: [] },
        { sql: 'SELECT key, value FROM settings', args: [] },
        { sql: 'SELECT * FROM report_runs ORDER BY id DESC LIMIT 15', args: [] },
      ],
      'write'
    );

    const pushCounts = new Map<number, number>();
    for (const r of toPlainRows<{ user_id: number; c: number }>(results[4])) {
      pushCounts.set(Number(r.user_id), Number(r.c));
    }
    const settings = new Map<string, string>();
    for (const r of toPlainRows<{ key: string; value: string }>(results[5])) {
      settings.set(r.key, r.value);
    }

    return {
      employees: toPlainRows<EmployeeRecord>(results[1]),
      weekEntries: toPlainRows<TimeEntryRecord>(results[2]),
      openEntries: toPlainRows<TimeEntryRecord>(results[3]),
      pushCounts,
      settings,
      reportRuns: toPlainRows<ReportRunRecord>(results[6]),
    };
  }

  /** Atomic clock-in: safe under simultaneous double clicks */
  public async clockIn(userId: number, nowIso?: string): Promise<{ entry: TimeEntryRecord; alreadyOpen: boolean }> {
    await this.sweepStaleEntries(nowIso);
    const now = nowInTz(this.timezone, nowIso);
    const workDate = now.toISODate()!;
    const iso = now.toISO()!;

    try {
      const res = await this.client.execute({
        sql: `INSERT INTO time_entries(user_id, work_date, clock_in_at, status)
              VALUES (?, ?, ?, 'OPEN')`,
        args: [userId, workDate, iso],
      });
      const created = (await this.queryOne<TimeEntryRecord>('SELECT * FROM time_entries WHERE id = ?', [
        Number(res.lastInsertRowid),
      ]))!;
      return { entry: created, alreadyOpen: false };
    } catch {
      const existing = await this.getOpenEntry(userId);
      if (existing) return { entry: existing, alreadyOpen: true };
      throw new Error('Kon niet inklokken');
    }
  }

  /** Clock-out with day-level break recalculation */
  public async clockOut(
    userId: number,
    nowIso?: string
  ): Promise<{
    entry: TimeEntryRecord | null;
    calc: { grossMinutes: number; breakMinutes: number; netMinutes: number } | null;
  }> {
    await this.sweepStaleEntries(nowIso);
    const emp = await this.getEmployeeById(userId);
    const open = await this.getOpenEntry(userId);
    if (!emp || !open) {
      return { entry: null, calc: null };
    }
    const now = nowInTz(this.timezone, nowIso);
    const clockOutIso = now.toISO()!;

    const updateRes = await this.client.execute({
      sql: `UPDATE time_entries
            SET clock_out_at = ?, status = 'COMPLETED'
            WHERE id = ? AND status = 'OPEN'`,
      args: [clockOutIso, open.id],
    });
    if (updateRes.rowsAffected === 0) {
      return { entry: null, calc: null };
    }

    const dayEntries = await this.getEntriesForDate(userId, open.work_date);
    const completed = dayEntries.filter((e) => e.status === 'COMPLETED' && e.clock_out_at);
    const dayCalc = calcDayMinutes(completed, {
      breakThresholdMin: emp.break_threshold_min,
      breakDurationMin: emp.break_duration_min,
    });

    await this.client.execute({
      sql: 'UPDATE time_entries SET break_minutes = ? WHERE id = ?',
      args: [dayCalc.breakMinutes, open.id],
    });

    const updated = await this.queryOne<TimeEntryRecord>('SELECT * FROM time_entries WHERE id = ?', [open.id]);
    return { entry: updated, calc: dayCalc };
  }

  /** Undo accidental clock-out today: reopens the most recent completed shift of today */
  public async reopenTodayShift(userId: number, nowIso?: string): Promise<TimeEntryRecord | null> {
    await this.sweepStaleEntries(nowIso);
    if (await this.getOpenEntry(userId)) {
      return this.getOpenEntry(userId);
    }
    const today = nowInTz(this.timezone, nowIso).toISODate()!;
    const latest = await this.queryOne<TimeEntryRecord>(
      `SELECT * FROM time_entries
       WHERE user_id = ? AND work_date = ? AND status = 'COMPLETED'
       ORDER BY clock_in_at DESC LIMIT 1`,
      [userId, today]
    );
    if (!latest) return null;

    await this.client.execute({
      sql: `UPDATE time_entries
            SET clock_out_at = NULL, break_minutes = NULL, status = 'OPEN'
            WHERE id = ? AND status = 'COMPLETED'`,
      args: [latest.id],
    });
    return this.queryOne<TimeEntryRecord>('SELECT * FROM time_entries WHERE id = ?', [latest.id]);
  }

  /** Fix an incomplete shift (forgot to clock out) */
  public async fixIncompleteEntry(
    userId: number,
    entryId: number,
    clockOutHHMM: string,
    note?: string
  ): Promise<TimeEntryRecord> {
    const emp = await this.getEmployeeById(userId);
    const entry = await this.queryOne<TimeEntryRecord>('SELECT * FROM time_entries WHERE id = ? AND user_id = ?', [
      entryId,
      userId,
    ]);

    if (!emp || !entry) throw new Error('Dienst niet gevonden');
    if (entry.status !== 'INCOMPLETE') throw new Error('Alleen onvolledige diensten kunnen worden aangevuld');

    const { hour, minute } = parseHHMM(clockOutHHMM);
    const start = nowInTz(this.timezone, entry.clock_in_at);
    const clockOutDt = start.set({ hour, minute, second: 0, millisecond: 0 });
    if (clockOutDt <= start) throw new Error('Uitkloktijd moet na de inkloktijd liggen');

    const clockOutIso = clockOutDt.toISO()!;
    const calc = calcShiftMinutes(entry.clock_in_at, clockOutIso, {
      breakThresholdMin: emp.break_threshold_min,
      breakDurationMin: emp.break_duration_min,
    });

    const cleanNote = (note ?? 'Uitkloktijd aangevuld').trim();
    await this.client.execute({
      sql: `UPDATE time_entries
            SET clock_out_at = ?, break_minutes = ?, status = 'COMPLETED', note = ?
            WHERE id = ?`,
      args: [clockOutIso, calc.breakMinutes, cleanNote, entry.id],
    });

    return (await this.queryOne<TimeEntryRecord>('SELECT * FROM time_entries WHERE id = ?', [entry.id]))!;
  }

  /** Click-to-edit any workday (fix wrong clock-in/out, enter missed day) */
  public async saveDayManual(
    userId: number,
    workDate: string,
    clockInHHMM: string,
    clockOutHHMM: string,
    note?: string
  ): Promise<TimeEntryRecord> {
    const emp = await this.getEmployeeById(userId);
    if (!emp) throw new Error('Medewerker niet gevonden');

    const dayDt = DateTime.fromISO(workDate, { zone: this.timezone });
    if (!dayDt.isValid || !/^\d{4}-\d{2}-\d{2}$/.test(workDate)) {
      throw new Error('Ongeldige datum');
    }

    const inTime = parseHHMM(clockInHHMM);
    const outTime = parseHHMM(clockOutHHMM);
    const startDt = dayDt.set({ hour: inTime.hour, minute: inTime.minute, second: 0, millisecond: 0 });
    const endDt = dayDt.set({ hour: outTime.hour, minute: outTime.minute, second: 0, millisecond: 0 });
    if (endDt <= startDt) {
      throw new Error('Uitkloktijd moet na de inkloktijd liggen');
    }

    const startIso = startDt.toISO()!;
    const endIso = endDt.toISO()!;
    const calc = calcShiftMinutes(startIso, endIso, {
      breakThresholdMin: emp.break_threshold_min,
      breakDurationMin: emp.break_duration_min,
    });

    const cleanNote = (note ?? 'Aangepast').trim() || null;

    await this.client.batch(
      [
        { sql: 'DELETE FROM time_entries WHERE user_id = ? AND work_date = ?', args: [userId, workDate] },
        {
          sql: `INSERT INTO time_entries(user_id, work_date, clock_in_at, clock_out_at, break_minutes, status, note)
                VALUES (?, ?, ?, ?, ?, 'COMPLETED', ?)`,
          args: [userId, workDate, startIso, endIso, calc.breakMinutes, cleanNote],
        },
      ],
      'write'
    );

    const rows = await this.getEntriesForDate(userId, workDate);
    return rows[0];
  }

  /** Delete all entries for one workday (e.g. accidental test clock-in) */
  public async deleteDayEntries(userId: number, workDate: string): Promise<number> {
    const res = await this.client.execute({
      sql: 'DELETE FROM time_entries WHERE user_id = ? AND work_date = ?',
      args: [userId, workDate],
    });
    return res.rowsAffected;
  }

  /** Add or update a single shift on a workday (preserves other shifts on the same day!) */
  public async saveShiftManual(input: {
    userId: number;
    entryId?: number | null;
    workDate: string;
    clockInHHMM: string;
    clockOutHHMM?: string | null;
    note?: string;
    nowIso?: string;
  }): Promise<TimeEntryRecord> {
    const emp = await this.getEmployeeById(input.userId);
    if (!emp) throw new Error('Medewerker niet gevonden');

    const dayDt = DateTime.fromISO(input.workDate, { zone: this.timezone });
    if (!dayDt.isValid || !/^\d{4}-\d{2}-\d{2}$/.test(input.workDate)) {
      throw new Error('Ongeldige datum');
    }

    const inTime = parseHHMM(input.clockInHHMM);
    const startDt = dayDt.set({ hour: inTime.hour, minute: inTime.minute, second: 0, millisecond: 0 });
    const startIso = startDt.toISO()!;
    const clockOutRaw = (input.clockOutHHMM ?? '').trim();
    const cleanNote = (input.note ?? 'Aangepast').trim() || null;

    if (clockOutRaw === '') {
      await this.sweepStaleEntries(input.nowIso);
    }

    let existing: TimeEntryRecord | null = null;
    if (input.entryId) {
      existing = await this.queryOne<TimeEntryRecord>(
        'SELECT * FROM time_entries WHERE id = ? AND user_id = ?',
        [input.entryId, input.userId]
      );
      if (!existing) throw new Error('Shift niet gevonden');
      if (existing.work_date !== input.workDate) throw new Error('Datum komt niet overeen met shift');
    }

    if (clockOutRaw !== '') {
      const outTime = parseHHMM(clockOutRaw);
      const endDt = dayDt.set({ hour: outTime.hour, minute: outTime.minute, second: 0, millisecond: 0 });
      if (endDt <= startDt) throw new Error('Uitkloktijd moet na de inkloktijd liggen');

      const endIso = endDt.toISO()!;
      const calc = calcShiftMinutes(startIso, endIso, {
        breakThresholdMin: emp.break_threshold_min,
        breakDurationMin: emp.break_duration_min,
      });

      if (existing) {
        await this.client.execute({
          sql: `UPDATE time_entries
                SET clock_in_at = ?, clock_out_at = ?, break_minutes = ?, break_overridden = 0, status = 'COMPLETED', note = ?
                WHERE id = ? AND user_id = ?`,
          args: [startIso, endIso, calc.breakMinutes, cleanNote, existing.id, input.userId],
        });
        return (await this.queryOne<TimeEntryRecord>('SELECT * FROM time_entries WHERE id = ?', [existing.id]))!;
      }

      const res = await this.client.execute({
        sql: `INSERT INTO time_entries(user_id, work_date, clock_in_at, clock_out_at, break_minutes, status, note)
              VALUES (?, ?, ?, ?, ?, 'COMPLETED', ?)`,
        args: [input.userId, input.workDate, startIso, endIso, calc.breakMinutes, cleanNote],
      });
      return (await this.queryOne<TimeEntryRecord>('SELECT * FROM time_entries WHERE id = ?', [
        Number(res.lastInsertRowid),
      ]))!;
    }

    // Pad B: geen uitkloktijd meegegeven
    const now = nowInTz(this.timezone, input.nowIso);
    const isToday = input.workDate === now.toISODate();

    if (existing) {
      if (existing.status === 'INCOMPLETE' && !isToday) {
        await this.client.execute({
          sql: `UPDATE time_entries
                SET clock_in_at = ?, clock_out_at = NULL, break_minutes = NULL, break_overridden = 0, status = 'INCOMPLETE', note = ?
                WHERE id = ? AND user_id = ?`,
          args: [startIso, cleanNote, existing.id, input.userId],
        });
        return (await this.queryOne<TimeEntryRecord>('SELECT * FROM time_entries WHERE id = ?', [existing.id]))!;
      }

      if (!isToday) {
        throw new Error('Vul een uitkloktijd in');
      }

      const open = await this.getOpenEntry(input.userId);
      if (open && open.id !== existing.id) {
        throw new Error('Je hebt al een lopende shift — vul een uitkloktijd in');
      }
      if (now.diff(startDt, 'minutes').minutes > MAX_OPEN_SHIFT_MINUTES) {
        throw new Error('Open shift mag maximaal 14 uur oud zijn — vul een uitkloktijd in');
      }

      try {
        await this.client.execute({
          sql: `UPDATE time_entries
                SET clock_in_at = ?, clock_out_at = NULL, break_minutes = NULL, break_overridden = 0, status = 'OPEN', note = ?
                WHERE id = ? AND user_id = ?`,
          args: [startIso, cleanNote, existing.id, input.userId],
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (/UNIQUE|constraint/i.test(msg)) {
          throw new Error('Je hebt al een lopende shift — vul een uitkloktijd in');
        }
        throw err;
      }
      return (await this.queryOne<TimeEntryRecord>('SELECT * FROM time_entries WHERE id = ?', [existing.id]))!;
    }

    if (!isToday) {
      throw new Error('Vul een uitkloktijd in');
    }

    const open = await this.getOpenEntry(input.userId);
    if (open) {
      throw new Error('Je hebt al een lopende shift — vul een uitkloktijd in');
    }
    if (now.diff(startDt, 'minutes').minutes > MAX_OPEN_SHIFT_MINUTES) {
      throw new Error('Open shift mag maximaal 14 uur oud zijn — vul een uitkloktijd in');
    }

    try {
      const res = await this.client.execute({
        sql: `INSERT INTO time_entries(user_id, work_date, clock_in_at, clock_out_at, break_minutes, break_overridden, status, note)
              VALUES (?, ?, ?, NULL, NULL, 0, 'OPEN', ?)`,
        args: [input.userId, input.workDate, startIso, cleanNote],
      });
      return (await this.queryOne<TimeEntryRecord>('SELECT * FROM time_entries WHERE id = ?', [
        Number(res.lastInsertRowid),
      ]))!;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/UNIQUE|constraint/i.test(msg)) {
        throw new Error('Je hebt al een lopende shift — vul een uitkloktijd in');
      }
      throw err;
    }
  }

  /** Delete one specific shift by id (leaves other shifts on the same day intact) */
  public async deleteShift(userId: number, entryId: number): Promise<number> {
    const res = await this.client.execute({
      sql: 'DELETE FROM time_entries WHERE id = ? AND user_id = ?',
      args: [entryId, userId],
    });
    return res.rowsAffected;
  }

  /** Clear all test hours/logs while keeping employees, links & push subscriptions intact */
  public async clearTestData(): Promise<void> {
    await this.client.batch(
      [
        { sql: 'DELETE FROM time_entries', args: [] },
        { sql: 'DELETE FROM notification_log', args: [] },
        { sql: 'DELETE FROM report_runs', args: [] },
      ],
      'write'
    );
  }

  public async insertCompletedEntryForTest(input: {
    userId: number;
    workDate: string;
    clockInIso: string;
    clockOutIso: string;
    breakMinutes?: number | null;
    breakOverridden?: number;
    status?: EntryStatus;
    note?: string | null;
  }): Promise<TimeEntryRecord> {
    const emp = (await this.getEmployeeById(input.userId))!;
    const calc = calcShiftMinutes(input.clockInIso, input.clockOutIso, {
      breakThresholdMin: emp.break_threshold_min,
      breakDurationMin: emp.break_duration_min,
      breakOverrideMin: input.breakMinutes,
    });
    const res = await this.client.execute({
      sql: `INSERT INTO time_entries(user_id, work_date, clock_in_at, clock_out_at, break_minutes, break_overridden, status, note)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      args: [
        input.userId,
        input.workDate,
        input.clockInIso,
        input.clockOutIso,
        calc.breakMinutes,
        input.breakOverridden ?? (input.breakMinutes !== undefined && input.breakMinutes !== null ? 1 : 0),
        input.status ?? 'COMPLETED',
        input.note ?? null,
      ],
    });
    return (await this.queryOne<TimeEntryRecord>('SELECT * FROM time_entries WHERE id = ?', [
      Number(res.lastInsertRowid),
    ]))!;
  }

  // Push subscriptions
  public async savePushSubscription(
    userId: number,
    sub: { endpoint: string; p256dh: string; auth: string }
  ): Promise<void> {
    const now = nowInTz(this.timezone).toISO()!;
    await this.client.execute({
      sql: `INSERT INTO push_subscriptions(user_id, endpoint, p256dh, auth, created_at)
            VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth`,
      args: [userId, sub.endpoint, sub.p256dh, sub.auth, now],
    });
  }

  public async listPushSubscriptions(userId: number): Promise<PushSubRecord[]> {
    return this.queryAll<PushSubRecord>('SELECT * FROM push_subscriptions WHERE user_id = ?', [userId]);
  }

  public async deletePushSubscription(endpoint: string): Promise<void> {
    await this.client.execute({
      sql: 'DELETE FROM push_subscriptions WHERE endpoint = ?',
      args: [endpoint],
    });
  }

  // Notification deduplication
  public async hasNotificationSent(userId: number, workDate: string, kind: string): Promise<boolean> {
    const row = await this.queryOne<{ x: number }>(
      'SELECT 1 as x FROM notification_log WHERE user_id = ? AND work_date = ? AND kind = ?',
      [userId, workDate, kind]
    );
    return Boolean(row);
  }

  public async logNotificationSent(
    userId: number,
    workDate: string,
    kind: string,
    channel: string
  ): Promise<boolean> {
    try {
      const now = nowInTz(this.timezone).toISO()!;
      await this.client.execute({
        sql: 'INSERT INTO notification_log(user_id, work_date, kind, channel, sent_at) VALUES (?, ?, ?, ?, ?)',
        args: [userId, workDate, kind, channel, now],
      });
      return true;
    } catch {
      return false;
    }
  }

  // Report runs (atomic claim + distinct statuses so OUTBOX/TEST never block real SENT)
  public async getReportRun(periodType: 'MONTH', periodKey: string): Promise<ReportRunRecord | null> {
    return this.queryOne<ReportRunRecord>(
      'SELECT * FROM report_runs WHERE period_type = ? AND period_key = ?',
      [periodType, periodKey]
    );
  }

  public async listReportRuns(limit = 50): Promise<ReportRunRecord[]> {
    return this.queryAll<ReportRunRecord>('SELECT * FROM report_runs ORDER BY id DESC LIMIT ?', [limit]);
  }

  /**
   * Atomically claims a month for automatic sending across multiple instances.
   * Returns true only if this caller won the claim.
   */
  public async claimAutoReport(periodKey: string, recipient: string): Promise<boolean> {
    const insertRes = await this.client.execute({
      sql: `INSERT OR IGNORE INTO report_runs(period_type, period_key, status, recipient, attempts)
            VALUES ('MONTH', ?, 'PENDING', ?, 0)`,
      args: [periodKey, recipient],
    });
    if (insertRes.rowsAffected === 1) return true;

    const retryRes = await this.client.execute({
      sql: `UPDATE report_runs
            SET status = 'PENDING', recipient = ?, last_error = NULL
            WHERE period_type = 'MONTH' AND period_key = ?
              AND ((status = 'FAILED' AND attempts < 3) OR status IN ('OUTBOX', 'TEST'))`,
      args: [recipient, periodKey],
    });
    return retryRes.rowsAffected === 1;
  }

  public async recordReportResult(input: {
    periodKey: string;
    status: ReportStatus;
    recipient: string;
    pdfSha256?: string | null;
    lastError?: string | null;
  }): Promise<ReportRunRecord> {
    const sentAt = input.status === 'SENT' ? nowInTz(this.timezone).toISO()! : null;
    await this.client.execute({
      sql: `INSERT INTO report_runs(period_type, period_key, status, recipient, pdf_sha256, attempts, last_error, sent_at)
            VALUES ('MONTH', ?, ?, ?, ?, 1, ?, ?)
            ON CONFLICT(period_type, period_key) DO UPDATE SET
              status = excluded.status,
              recipient = excluded.recipient,
              pdf_sha256 = COALESCE(excluded.pdf_sha256, report_runs.pdf_sha256),
              attempts = report_runs.attempts + 1,
              last_error = excluded.last_error,
              sent_at = COALESCE(excluded.sent_at, report_runs.sent_at)`,
      args: [
        input.periodKey,
        input.status,
        input.recipient,
        input.pdfSha256 ?? null,
        input.lastError ?? null,
        sentAt,
      ],
    });
    return (await this.getReportRun('MONTH', input.periodKey))!;
  }

  public close(): void {
    this.client.close();
  }
}
