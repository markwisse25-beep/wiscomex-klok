import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createClient, type Client, type InValue, type ResultSet } from '@libsql/client';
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

function toPlainRows<T>(res: ResultSet): T[] {
  return res.rows.map((row) => {
    const obj: Record<string, unknown> = {};
    for (const col of res.columns) {
      obj[col] = row[col];
    }
    return obj as T;
  });
}

export class KlokDb {
  public readonly client: Client;
  public readonly timezone: string;
  private readonly isLocalFile: boolean;

  constructor(
    dbPathOrOpts: string | { dbPath: string; tursoUrl?: string; tursoAuthToken?: string },
    timezone = 'Europe/Amsterdam'
  ) {
    this.timezone = timezone;
    const opts = typeof dbPathOrOpts === 'string' ? { dbPath: dbPathOrOpts } : dbPathOrOpts;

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

  public async updateEmployee(
    id: number,
    patch: Partial<{
      name: string;
      email: string;
      weekly_hours: number;
      break_duration_min: number;
      reminder_time: string;
      active: number;
    }>
  ): Promise<EmployeeRecord | null> {
    const current = await this.getEmployeeById(id);
    if (!current) return null;
    await this.client.execute({
      sql: `UPDATE employees
            SET name = ?, email = ?, weekly_hours = ?, break_duration_min = ?, reminder_time = ?, active = ?
            WHERE id = ?`,
      args: [
        patch.name ?? current.name,
        patch.email ?? current.email,
        patch.weekly_hours ?? current.weekly_hours,
        patch.break_duration_min ?? current.break_duration_min,
        patch.reminder_time ?? current.reminder_time,
        patch.active ?? current.active,
        id,
      ],
    });
    return this.getEmployeeById(id);
  }

  public async sweepStaleEntries(nowIso?: string): Promise<number> {
    const now = nowInTz(this.timezone, nowIso);
    const openEntries = await this.queryAll<TimeEntryRecord>("SELECT * FROM time_entries WHERE status = 'OPEN'");
    let count = 0;
    for (const entry of openEntries) {
      if (isEntryStale(entry, now)) {
        await this.client.execute({
          sql: "UPDATE time_entries SET status = 'INCOMPLETE' WHERE id = ? AND status = 'OPEN'",
          args: [entry.id],
        });
        count += 1;
      }
    }
    return count;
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

  public async clockIn(userId: number, nowIso?: string): Promise<{ entry: TimeEntryRecord; alreadyOpen: boolean }> {
    await this.sweepStaleEntries(nowIso);
    const existingOpen = await this.getOpenEntry(userId);
    if (existingOpen) {
      return { entry: existingOpen, alreadyOpen: true };
    }

    const now = nowInTz(this.timezone, nowIso);
    const workDate = now.toISODate()!;
    const iso = now.toISO()!;
    const res = await this.client.execute({
      sql: `INSERT INTO time_entries(user_id, work_date, clock_in_at, status)
            VALUES (?, ?, ?, 'OPEN')`,
      args: [userId, workDate, iso],
    });

    const created = (await this.queryOne<TimeEntryRecord>('SELECT * FROM time_entries WHERE id = ?', [
      Number(res.lastInsertRowid),
    ]))!;
    return { entry: created, alreadyOpen: false };
  }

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
    const calc = calcShiftMinutes(open.clock_in_at, clockOutIso, {
      breakThresholdMin: emp.break_threshold_min,
      breakDurationMin: emp.break_duration_min,
    });

    await this.client.execute({
      sql: `UPDATE time_entries
            SET clock_out_at = ?, break_minutes = ?, status = 'COMPLETED'
            WHERE id = ? AND status = 'OPEN'`,
      args: [clockOutIso, calc.breakMinutes, open.id],
    });

    const updated = await this.queryOne<TimeEntryRecord>('SELECT * FROM time_entries WHERE id = ?', [open.id]);
    return { entry: updated, calc };
  }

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
    await this.client.execute({
      sql: `UPDATE time_entries
            SET clock_out_at = ?, break_minutes = ?, status = 'COMPLETED', note = ?
            WHERE id = ?`,
      args: [clockOutIso, calc.breakMinutes, cleanNote, entry.id],
    });

    return (await this.queryOne<TimeEntryRecord>('SELECT * FROM time_entries WHERE id = ?', [entry.id]))!;
  }

  public async insertCompletedEntryForTest(input: {
    userId: number;
    workDate: string;
    clockInIso: string;
    clockOutIso: string;
    breakMinutes?: number | null;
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
      sql: `INSERT INTO time_entries(user_id, work_date, clock_in_at, clock_out_at, break_minutes, status, note)
            VALUES (?, ?, ?, ?, ?, ?, ?)`,
      args: [
        input.userId,
        input.workDate,
        input.clockInIso,
        input.clockOutIso,
        calc.breakMinutes,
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

  // Report runs (idempotency)
  public async getReportRun(periodType: 'WEEK' | 'MONTH', periodKey: string): Promise<ReportRunRecord | null> {
    return this.queryOne<ReportRunRecord>(
      'SELECT * FROM report_runs WHERE period_type = ? AND period_key = ?',
      [periodType, periodKey]
    );
  }

  public async listReportRuns(limit = 20): Promise<ReportRunRecord[]> {
    return this.queryAll<ReportRunRecord>('SELECT * FROM report_runs ORDER BY id DESC LIMIT ?', [limit]);
  }

  public async recordReportAttempt(input: {
    periodType: 'WEEK' | 'MONTH';
    periodKey: string;
    status: 'PENDING' | 'SENT' | 'FAILED';
    recipient: string;
    pdfSha256?: string | null;
    lastError?: string | null;
  }): Promise<ReportRunRecord> {
    const now = input.status === 'SENT' ? nowInTz(this.timezone).toISO()! : null;
    await this.client.execute({
      sql: `INSERT INTO report_runs(period_type, period_key, status, recipient, pdf_sha256, attempts, last_error, sent_at)
            VALUES (?, ?, ?, ?, ?, 1, ?, ?)
            ON CONFLICT(period_type, period_key) DO UPDATE SET
              status = excluded.status,
              recipient = excluded.recipient,
              pdf_sha256 = COALESCE(excluded.pdf_sha256, report_runs.pdf_sha256),
              attempts = report_runs.attempts + 1,
              last_error = excluded.last_error,
              sent_at = COALESCE(excluded.sent_at, report_runs.sent_at)`,
      args: [
        input.periodType,
        input.periodKey,
        input.status,
        input.recipient,
        input.pdfSha256 ?? null,
        input.lastError ?? null,
        now,
      ],
    });
    return (await this.getReportRun(input.periodType, input.periodKey))!;
  }

  public close(): void {
    this.client.close();
  }
}
