import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  DEFAULT_BREAK_DURATION_MIN,
  DEFAULT_BREAK_THRESHOLD_MIN,
  DEFAULT_WEEKLY_CONTRACT_HOURS,
  EntryStatus,
  TimeEntryRecord,
  calcShiftMinutes,
  isEntryStale,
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

export interface ReportRunRecord {
  id: number;
  period_type: 'WEEK' | 'MONTH';
  period_key: string;
  status: 'PENDING' | 'SENT' | 'FAILED';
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

export class KlokDb {
  public readonly db: DatabaseSync;
  public readonly timezone: string;

  constructor(dbPath: string, timezone = 'Europe/Amsterdam') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    this.db = new DatabaseSync(dbPath);
    this.timezone = timezone;
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.migrate();
  }

  private migrate(): void {
    this.db.exec(`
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
        period_type TEXT NOT NULL CHECK(period_type IN ('WEEK','MONTH')),
        period_key TEXT NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('PENDING','SENT','FAILED')),
        recipient TEXT NOT NULL,
        pdf_sha256 TEXT,
        attempts INTEGER NOT NULL DEFAULT 0,
        last_error TEXT,
        sent_at TEXT,
        UNIQUE(period_type, period_key)
      );
    `);
  }

  public initDefaults(config: AppConfig): { adminToken: string; seededEmployees: EmployeeRecord[] } {
    let adminToken = config.adminToken || this.getSetting('admin_token') || '';
    if (!adminToken) {
      adminToken = `admin-${crypto.randomBytes(10).toString('hex')}`;
      this.setSetting('admin_token', adminToken);
    } else if (config.adminToken) {
      this.setSetting('admin_token', config.adminToken);
    }

    if (this.getSetting('auto_email_enabled') === null) {
      this.setSetting('auto_email_enabled', config.autoEmailEnabled ? 'true' : 'false');
    }
    if (this.getSetting('rinus_email') === null && config.rinusEmail) {
      this.setSetting('rinus_email', config.rinusEmail);
    }

    const existingCount = (
      this.db.prepare('SELECT COUNT(*) as c FROM employees').get() as { c: number }
    ).c;

    const seededEmployees: EmployeeRecord[] = [];
    if (existingCount === 0) {
      for (const emp of config.seedEmployees) {
        seededEmployees.push(this.createEmployee({ name: emp.name, email: emp.email }));
      }
    }
    return { adminToken, seededEmployees };
  }

  public getSetting(key: string): string | null {
    const row = this.db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as
      | { value: string }
      | undefined;
    return row ? row.value : null;
  }

  public setSetting(key: string, value: string): void {
    this.db
      .prepare(
        'INSERT INTO settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
      )
      .run(key, value);
  }

  public createEmployee(input: {
    name: string;
    email?: string;
    token?: string;
    weeklyHours?: number;
    breakThresholdMin?: number;
    breakDurationMin?: number;
    reminderTime?: string;
  }): EmployeeRecord {
    const token = input.token || generateEmployeeToken(input.name);
    const createdAt = nowInTz(this.timezone).toISO()!;
    const res = this.db
      .prepare(
        `INSERT INTO employees(name, email, token, weekly_hours, break_threshold_min, break_duration_min, reminder_time, active, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)`
      )
      .run(
        input.name.trim(),
        (input.email ?? '').trim(),
        token,
        input.weeklyHours ?? DEFAULT_WEEKLY_CONTRACT_HOURS,
        input.breakThresholdMin ?? DEFAULT_BREAK_THRESHOLD_MIN,
        input.breakDurationMin ?? DEFAULT_BREAK_DURATION_MIN,
        input.reminderTime ?? '08:05',
        createdAt
      );
    return this.getEmployeeById(Number(res.lastInsertRowid))!;
  }

  public listEmployees(onlyActive = true): EmployeeRecord[] {
    const sql = onlyActive
      ? 'SELECT * FROM employees WHERE active = 1 ORDER BY id ASC'
      : 'SELECT * FROM employees ORDER BY id ASC';
    return this.db.prepare(sql).all() as unknown as EmployeeRecord[];
  }

  public getEmployeeById(id: number): EmployeeRecord | null {
    return (
      (this.db.prepare('SELECT * FROM employees WHERE id = ?').get(id) as unknown as EmployeeRecord | undefined) ??
      null
    );
  }

  public getEmployeeByToken(token: string): EmployeeRecord | null {
    return (
      (this.db
        .prepare('SELECT * FROM employees WHERE token = ? AND active = 1')
        .get(token) as unknown as EmployeeRecord | undefined) ?? null
    );
  }

  public updateEmployee(
    id: number,
    patch: Partial<{ name: string; email: string; weekly_hours: number; break_duration_min: number; reminder_time: string; active: number }>
  ): EmployeeRecord | null {
    const current = this.getEmployeeById(id);
    if (!current) return null;
    this.db
      .prepare(
        `UPDATE employees
         SET name = ?, email = ?, weekly_hours = ?, break_duration_min = ?, reminder_time = ?, active = ?
         WHERE id = ?`
      )
      .run(
        patch.name ?? current.name,
        patch.email ?? current.email,
        patch.weekly_hours ?? current.weekly_hours,
        patch.break_duration_min ?? current.break_duration_min,
        patch.reminder_time ?? current.reminder_time,
        patch.active ?? current.active,
        id
      );
    return this.getEmployeeById(id);
  }

  public sweepStaleEntries(nowIso?: string): number {
    const now = nowInTz(this.timezone, nowIso);
    const openEntries = this.db
      .prepare("SELECT * FROM time_entries WHERE status = 'OPEN'")
      .all() as unknown as TimeEntryRecord[];
    let count = 0;
    for (const entry of openEntries) {
      if (isEntryStale(entry, now)) {
        this.db
          .prepare("UPDATE time_entries SET status = 'INCOMPLETE' WHERE id = ? AND status = 'OPEN'")
          .run(entry.id);
        count += 1;
      }
    }
    return count;
  }

  public getOpenEntry(userId: number): TimeEntryRecord | null {
    return (
      (this.db
        .prepare("SELECT * FROM time_entries WHERE user_id = ? AND status = 'OPEN' LIMIT 1")
        .get(userId) as unknown as TimeEntryRecord | undefined) ?? null
    );
  }

  public getEntriesForRange(userId: number, startDate: string, endDate: string): TimeEntryRecord[] {
    return this.db
      .prepare(
        'SELECT * FROM time_entries WHERE user_id = ? AND work_date >= ? AND work_date <= ? ORDER BY clock_in_at ASC'
      )
      .all(userId, startDate, endDate) as unknown as TimeEntryRecord[];
  }

  public getEntriesForDate(userId: number, workDate: string): TimeEntryRecord[] {
    return this.db
      .prepare('SELECT * FROM time_entries WHERE user_id = ? AND work_date = ? ORDER BY clock_in_at ASC')
      .all(userId, workDate) as unknown as TimeEntryRecord[];
  }

  public getIncompleteEntries(userId: number): TimeEntryRecord[] {
    return this.db
      .prepare("SELECT * FROM time_entries WHERE user_id = ? AND status = 'INCOMPLETE' ORDER BY work_date DESC")
      .all(userId) as unknown as TimeEntryRecord[];
  }

  public clockIn(userId: number, nowIso?: string): { entry: TimeEntryRecord; alreadyOpen: boolean } {
    this.sweepStaleEntries(nowIso);
    const existingOpen = this.getOpenEntry(userId);
    if (existingOpen) {
      return { entry: existingOpen, alreadyOpen: true };
    }

    const now = nowInTz(this.timezone, nowIso);
    const workDate = now.toISODate()!;
    const iso = now.toISO()!;
    const res = this.db
      .prepare(
        `INSERT INTO time_entries(user_id, work_date, clock_in_at, status)
         VALUES (?, ?, ?, 'OPEN')`
      )
      .run(userId, workDate, iso);

    const created = this.db
      .prepare('SELECT * FROM time_entries WHERE id = ?')
      .get(Number(res.lastInsertRowid)) as unknown as TimeEntryRecord;
    return { entry: created, alreadyOpen: false };
  }

  public clockOut(
    userId: number,
    nowIso?: string
  ): { entry: TimeEntryRecord | null; calc: { grossMinutes: number; breakMinutes: number; netMinutes: number } | null } {
    this.sweepStaleEntries(nowIso);
    const emp = this.getEmployeeById(userId);
    const open = this.getOpenEntry(userId);
    if (!emp || !open) {
      return { entry: null, calc: null };
    }
    const now = nowInTz(this.timezone, nowIso);
    const clockOutIso = now.toISO()!;
    const calc = calcShiftMinutes(open.clock_in_at, clockOutIso, {
      breakThresholdMin: emp.break_threshold_min,
      breakDurationMin: emp.break_duration_min,
    });

    this.db
      .prepare(
        `UPDATE time_entries
         SET clock_out_at = ?, break_minutes = ?, status = 'COMPLETED'
         WHERE id = ? AND status = 'OPEN'`
      )
      .run(clockOutIso, calc.breakMinutes, open.id);

    const updated = this.db
      .prepare('SELECT * FROM time_entries WHERE id = ?')
      .get(open.id) as unknown as TimeEntryRecord;

    return { entry: updated, calc };
  }

  public fixIncompleteEntry(
    userId: number,
    entryId: number,
    clockOutHHMM: string,
    note?: string
  ): TimeEntryRecord {
    const emp = this.getEmployeeById(userId);
    const entry = this.db
      .prepare('SELECT * FROM time_entries WHERE id = ? AND user_id = ?')
      .get(entryId, userId) as unknown as TimeEntryRecord | undefined;

    if (!emp || !entry) {
      throw new Error('Dienst niet gevonden');
    }
    if (entry.status !== 'INCOMPLETE') {
      throw new Error('Alleen onvolledige diensten kunnen worden aangevuld');
    }

    const match = /^(\d{1,2}):(\d{2})$/.exec(clockOutHHMM.trim());
    if (!match) {
      throw new Error('Gebruik tijdformaat UU:MM (bijv. 17:00)');
    }
    const hour = Number(match[1]);
    const minute = Number(match[2]);
    if (hour < 0 || hour > 23 || minute < 0 || minute > 59) {
      throw new Error('Ongeldige tijd');
    }

    const start = nowInTz(this.timezone, entry.clock_in_at);
    const clockOutDt = start.set({ hour, minute, second: 0, millisecond: 0 });
    if (clockOutDt <= start) {
      throw new Error('Uitkloktijd moet na de inkloktijd liggen');
    }

    const clockOutIso = clockOutDt.toISO()!;
    const calc = calcShiftMinutes(entry.clock_in_at, clockOutIso, {
      breakThresholdMin: emp.break_threshold_min,
      breakDurationMin: emp.break_duration_min,
    });

    const cleanNote = (note ?? 'Uitkloktijd aangevuld').trim();
    this.db
      .prepare(
        `UPDATE time_entries
         SET clock_out_at = ?, break_minutes = ?, status = 'COMPLETED', note = ?
         WHERE id = ?`
      )
      .run(clockOutIso, calc.breakMinutes, cleanNote, entry.id);

    return this.db
      .prepare('SELECT * FROM time_entries WHERE id = ?')
      .get(entry.id) as unknown as TimeEntryRecord;
  }

  public insertCompletedEntryForTest(input: {
    userId: number;
    workDate: string;
    clockInIso: string;
    clockOutIso: string;
    breakMinutes?: number | null;
    status?: EntryStatus;
    note?: string | null;
  }): TimeEntryRecord {
    const emp = this.getEmployeeById(input.userId)!;
    const calc = calcShiftMinutes(input.clockInIso, input.clockOutIso, {
      breakThresholdMin: emp.break_threshold_min,
      breakDurationMin: emp.break_duration_min,
      breakOverrideMin: input.breakMinutes,
    });
    const res = this.db
      .prepare(
        `INSERT INTO time_entries(user_id, work_date, clock_in_at, clock_out_at, break_minutes, status, note)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        input.userId,
        input.workDate,
        input.clockInIso,
        input.clockOutIso,
        calc.breakMinutes,
        input.status ?? 'COMPLETED',
        input.note ?? null
      );
    return this.db
      .prepare('SELECT * FROM time_entries WHERE id = ?')
      .get(Number(res.lastInsertRowid)) as unknown as TimeEntryRecord;
  }

  // Push subscriptions
  public savePushSubscription(userId: number, sub: { endpoint: string; p256dh: string; auth: string }): void {
    const now = nowInTz(this.timezone).toISO()!;
    this.db
      .prepare(
        `INSERT INTO push_subscriptions(user_id, endpoint, p256dh, auth, created_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth`
      )
      .run(userId, sub.endpoint, sub.p256dh, sub.auth, now);
  }

  public listPushSubscriptions(userId: number): PushSubRecord[] {
    return this.db
      .prepare('SELECT * FROM push_subscriptions WHERE user_id = ?')
      .all(userId) as unknown as PushSubRecord[];
  }

  public deletePushSubscription(endpoint: string): void {
    this.db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?').run(endpoint);
  }

  // Notification deduplication
  public hasNotificationSent(userId: number, workDate: string, kind: string): boolean {
    const row = this.db
      .prepare('SELECT 1 FROM notification_log WHERE user_id = ? AND work_date = ? AND kind = ?')
      .get(userId, workDate, kind);
    return Boolean(row);
  }

  public logNotificationSent(userId: number, workDate: string, kind: string, channel: string): boolean {
    try {
      const now = nowInTz(this.timezone).toISO()!;
      this.db
        .prepare(
          'INSERT INTO notification_log(user_id, work_date, kind, channel, sent_at) VALUES (?, ?, ?, ?, ?)'
        )
        .run(userId, workDate, kind, channel, now);
      return true;
    } catch {
      return false;
    }
  }

  // Report runs (idempotency)
  public getReportRun(periodType: 'WEEK' | 'MONTH', periodKey: string): ReportRunRecord | null {
    return (
      (this.db
        .prepare('SELECT * FROM report_runs WHERE period_type = ? AND period_key = ?')
        .get(periodType, periodKey) as unknown as ReportRunRecord | undefined) ?? null
    );
  }

  public listReportRuns(limit = 20): ReportRunRecord[] {
    return this.db
      .prepare('SELECT * FROM report_runs ORDER BY id DESC LIMIT ?')
      .all(limit) as unknown as ReportRunRecord[];
  }

  public recordReportAttempt(input: {
    periodType: 'WEEK' | 'MONTH';
    periodKey: string;
    status: 'PENDING' | 'SENT' | 'FAILED';
    recipient: string;
    pdfSha256?: string | null;
    lastError?: string | null;
  }): ReportRunRecord {
    const now = input.status === 'SENT' ? nowInTz(this.timezone).toISO()! : null;
    this.db
      .prepare(
        `INSERT INTO report_runs(period_type, period_key, status, recipient, pdf_sha256, attempts, last_error, sent_at)
         VALUES (?, ?, ?, ?, ?, 1, ?, ?)
         ON CONFLICT(period_type, period_key) DO UPDATE SET
           status = excluded.status,
           recipient = excluded.recipient,
           pdf_sha256 = COALESCE(excluded.pdf_sha256, report_runs.pdf_sha256),
           attempts = report_runs.attempts + 1,
           last_error = excluded.last_error,
           sent_at = COALESCE(excluded.sent_at, report_runs.sent_at)`
      )
      .run(
        input.periodType,
        input.periodKey,
        input.status,
        input.recipient,
        input.pdfSha256 ?? null,
        input.lastError ?? null,
        now
      );
    return this.getReportRun(input.periodType, input.periodKey)!;
  }

  public close(): void {
    this.db.close();
  }
}
