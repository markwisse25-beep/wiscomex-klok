import { DateTime } from 'luxon';
import type { AppConfig } from './config.js';
import type { KlokDb } from './db.js';
import type { MailerService } from './mailer.js';
import type { PushService } from './push.js';
import {
  buildMonthReportPdf,
  buildShortEmailBody,
  buildWeekReportPdf,
  type EmployeeMonthReport,
  type EmployeeWeekReport,
} from './pdf.js';
import { buildMonthSummary, buildWeekSummary, nowInTz } from './time-calc.js';

export class SchedulerService {
  private readonly db: KlokDb;
  private readonly config: AppConfig;
  private readonly push: PushService;
  private readonly mailer: MailerService;
  private timer: NodeJS.Timeout | null = null;
  private readonly inFlightReminders = new Set<string>();
  private readonly inFlightReports = new Set<string>();
  public lastTickAt: string | null = null;

  constructor(db: KlokDb, config: AppConfig, push: PushService, mailer: MailerService) {
    this.db = db;
    this.config = config;
    this.push = push;
    this.mailer = mailer;
  }

  public start(): void {
    if (this.timer) return;
    void this.tick();
    this.timer = setInterval(() => {
      void this.tick();
    }, 60_000);
    this.timer.unref();
  }

  public stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  public async tick(nowIso?: string): Promise<{
    swept: number;
    remindersSent: number;
    reportsSent: number;
  }> {
    const now = nowInTz(this.config.timezone, nowIso);
    this.lastTickAt = now.toISO();

    const swept = await this.db.sweepStaleEntries(now.toISO()!);
    const remindersSent = await this.checkMorningReminders(now);
    const reportsSent = await this.checkScheduledReports(now);

    return { swept, remindersSent, reportsSent };
  }

  public async checkMorningReminders(now: DateTime): Promise<number> {
    if (now.weekday > 5) return 0;

    const today = now.toISODate()!;
    const currentHHMM = now.toFormat('HH:mm');
    if (currentHHMM > '11:00') return 0;

    let sentTotal = 0;
    const employees = await this.db.listEmployees(true);

    for (const emp of employees) {
      const targetTime = emp.reminder_time || '08:05';
      if (currentHHMM < targetTime) continue;

      const todayEntries = await this.db.getEntriesForDate(emp.id, today);
      if (todayEntries.length > 0) continue;

      if (await this.db.hasNotificationSent(emp.id, today, 'CLOCK_IN')) continue;

      const lockKey = `${emp.id}:${today}`;
      if (this.inFlightReminders.has(lockKey)) continue;
      this.inFlightReminders.add(lockKey);
      try {
        if (await this.db.hasNotificationSent(emp.id, today, 'CLOCK_IN')) continue;
        const url = `/u/${emp.token}`;
        const elevenAm = now.set({ hour: 11, minute: 0, second: 0, millisecond: 0 });
        const ttlSeconds = Math.max(300, Math.round(elevenAm.diff(now, 'seconds').seconds));
        const pushRes = await this.push.sendToEmployee(
          emp.id,
          {
            title: `Wiscomex Klok — Hoi ${emp.name}`,
            body: 'Vergeten in te klokken om 08:00? Tik hier om direct in te klokken.',
            url,
          },
          { ttlSeconds }
        );

        if (pushRes.sent > 0) {
          await this.db.logNotificationSent(emp.id, today, 'CLOCK_IN', 'web_push');
          sentTotal += 1;
        }
      } finally {
        this.inFlightReminders.delete(lockKey);
      }
    }

    return sentTotal;
  }

  public async checkScheduledReports(now: DateTime): Promise<number> {
    const autoEnabled = (await this.db.getSetting('auto_email_enabled')) === 'true';
    const recipient = (await this.db.getSetting('rinus_email')) || this.config.rinusEmail;
    if (!autoEnabled && !this.config.dryRunRecipient) return 0;
    if (!recipient && !this.config.dryRunRecipient) return 0;

    let sent = 0;

    const startDt = DateTime.fromISO(this.config.reportsStartDate, { zone: this.config.timezone }).startOf('month');
    if (startDt.isValid) {
      let cursor = startDt;
      const latestAllowed =
        now.day === 1 && now.hour < 7
          ? now.minus({ months: 2 }).startOf('month')
          : now.minus({ months: 1 }).startOf('month');

      while (cursor <= latestAllowed) {
        const monthKey = `${cursor.year}-${String(cursor.month).padStart(2, '0')}`;
        const existing = await this.db.getReportRun('MONTH', monthKey);
        if (!existing || (existing.status === 'FAILED' && existing.attempts < 3)) {
          const ok = await this.sendMonthReport(cursor.year, cursor.month, false);
          if (ok) sent += 1;
        }
        cursor = cursor.plus({ months: 1 });
      }
    }

    if (this.config.weeklyEmailEnabled && (now.weekday > 1 || now.hour >= 7)) {
      const prevWeek = now.minus({ weeks: 1 });
      const weekKey = `${prevWeek.weekYear}-W${String(prevWeek.weekNumber).padStart(2, '0')}`;
      const weekStart = DateTime.fromObject(
        { weekYear: prevWeek.weekYear, weekNumber: prevWeek.weekNumber, weekday: 1 },
        { zone: this.config.timezone }
      ).toISODate()!;

      if (weekStart >= this.config.reportsStartDate) {
        const existing = await this.db.getReportRun('WEEK', weekKey);
        if (!existing || (existing.status === 'FAILED' && existing.attempts < 3)) {
          const ok = await this.sendWeekReport(prevWeek.weekYear, prevWeek.weekNumber, false);
          if (ok) sent += 1;
        }
      }
    }

    return sent;
  }

  public async buildMonthReportData(year: number, month: number): Promise<{
    monthKey: string;
    monthLabel: string;
    reports: EmployeeMonthReport[];
  }> {
    const first = DateTime.fromObject({ year, month, day: 1 }, { zone: this.config.timezone });
    const queryStart = first.minus({ days: 7 }).toISODate()!;
    const queryEnd = first.endOf('month').toISODate()!;

    const employees = await this.db.listEmployees(true);
    const reports: EmployeeMonthReport[] = [];
    for (const employee of employees) {
      const entries = await this.db.getEntriesForRange(employee.id, queryStart, queryEnd);
      const summary = buildMonthSummary(entries, year, month, {
        tz: this.config.timezone,
        weeklyContractHours: employee.weekly_hours,
        breakThresholdMin: employee.break_threshold_min,
        breakDurationMin: employee.break_duration_min,
      });
      reports.push({ employee, summary });
    }

    const monthKey = `${year}-${String(month).padStart(2, '0')}`;
    const monthLabel = reports[0]?.summary.monthLabel ?? monthKey;
    return { monthKey, monthLabel, reports };
  }

  public async buildWeekReportData(isoYear: number, isoWeek: number): Promise<{
    weekKey: string;
    reports: EmployeeWeekReport[];
  }> {
    const start = DateTime.fromObject(
      { weekYear: isoYear, weekNumber: isoWeek, weekday: 1 },
      { zone: this.config.timezone }
    );
    const end = start.plus({ days: 6 });

    const employees = await this.db.listEmployees(true);
    const reports: EmployeeWeekReport[] = [];
    for (const employee of employees) {
      const entries = await this.db.getEntriesForRange(employee.id, start.toISODate()!, end.toISODate()!);
      const summary = buildWeekSummary(entries, isoYear, isoWeek, {
        tz: this.config.timezone,
        weeklyContractHours: employee.weekly_hours,
        breakThresholdMin: employee.break_threshold_min,
        breakDurationMin: employee.break_duration_min,
      });
      reports.push({ employee, summary });
    }

    const weekKey = `${isoYear}-W${String(isoWeek).padStart(2, '0')}`;
    return { weekKey, reports };
  }

  public async sendMonthReport(year: number, month: number, force = false): Promise<boolean> {
    const monthKey = `${year}-${String(month).padStart(2, '0')}`;
    const lockKey = `MONTH:${monthKey}`;
    if (this.inFlightReports.has(lockKey)) return false;
    this.inFlightReports.add(lockKey);
    try {
      if (!force) {
        const existing = await this.db.getReportRun('MONTH', monthKey);
        if (existing?.status === 'SENT') return false;
      }

      const { monthLabel, reports } = await this.buildMonthReportData(year, month);
      const recipient =
        (await this.db.getSetting('rinus_email')) || this.config.rinusEmail || this.config.dryRunRecipient;
      try {
        const pdf = await buildMonthReportPdf(reports, monthLabel, this.config.timezone);
        const text = buildShortEmailBody(
          monthLabel,
          reports.map((r) => ({
            name: r.employee.name,
            workedDays: r.summary.workedDays,
            netMinutes: r.summary.totalNetMinutes,
            incompleteCount: r.summary.incompleteCount,
          }))
        );

        const res = await this.mailer.send({
          to: recipient,
          subject: `Wiscomex Urenoverzicht — ${monthLabel}`,
          text,
          attachmentFilename: `wiscomex-uren-${monthKey}.pdf`,
          attachmentBuffer: pdf,
        });

        await this.db.recordReportAttempt({
          periodType: 'MONTH',
          periodKey: monthKey,
          status: 'SENT',
          recipient: res.recipient,
          pdfSha256: res.pdfSha256,
        });
        return true;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        await this.db.recordReportAttempt({
          periodType: 'MONTH',
          periodKey: monthKey,
          status: 'FAILED',
          recipient: recipient || '(onbekend)',
          lastError: msg,
        });
        return false;
      }
    } finally {
      this.inFlightReports.delete(lockKey);
    }
  }

  public async sendWeekReport(isoYear: number, isoWeek: number, force = false): Promise<boolean> {
    const weekKey = `${isoYear}-W${String(isoWeek).padStart(2, '0')}`;
    const lockKey = `WEEK:${weekKey}`;
    if (this.inFlightReports.has(lockKey)) return false;
    this.inFlightReports.add(lockKey);
    try {
      if (!force) {
        const existing = await this.db.getReportRun('WEEK', weekKey);
        if (existing?.status === 'SENT') return false;
      }

      const { reports } = await this.buildWeekReportData(isoYear, isoWeek);
      const recipient =
        (await this.db.getSetting('rinus_email')) || this.config.rinusEmail || this.config.dryRunRecipient;
      try {
        const pdf = await buildWeekReportPdf(reports, weekKey, this.config.timezone);
        const text = buildShortEmailBody(
          `week ${weekKey}`,
          reports.map((r) => ({
            name: r.employee.name,
            workedDays: r.summary.workedDays,
            netMinutes: r.summary.totalNetMinutes,
            incompleteCount: r.summary.incompleteCount,
          }))
        );

        const res = await this.mailer.send({
          to: recipient,
          subject: `Wiscomex Weekoverzicht — ${weekKey}`,
          text,
          attachmentFilename: `wiscomex-week-${weekKey}.pdf`,
          attachmentBuffer: pdf,
        });

        await this.db.recordReportAttempt({
          periodType: 'WEEK',
          periodKey: weekKey,
          status: 'SENT',
          recipient: res.recipient,
          pdfSha256: res.pdfSha256,
        });
        return true;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        await this.db.recordReportAttempt({
          periodType: 'WEEK',
          periodKey: weekKey,
          status: 'FAILED',
          recipient: recipient || '(onbekend)',
          lastError: msg,
        });
        return false;
      }
    } finally {
      this.inFlightReports.delete(lockKey);
    }
  }
}
