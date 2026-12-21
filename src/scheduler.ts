import { DateTime } from 'luxon';
import type { AppConfig } from './config.js';
import type { KlokDb } from './db.js';
import type { MailerService } from './mailer.js';
import type { PushService } from './push.js';
import { buildMonthReportPdf, buildShortEmailBody, type EmployeeMonthReport } from './pdf.js';
import { buildMonthSummary, nowInTz } from './time-calc.js';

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
    void this.tick().catch((err) => console.error('Scheduler tick fout:', err));
    this.timer = setInterval(() => {
      void this.tick().catch((err) => console.error('Scheduler tick fout:', err));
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
    const todayEntriesAll = await this.db.getAllEntriesForRange(today, today);
    const clockedToday = new Set(todayEntriesAll.map((e) => e.user_id));

    for (const emp of employees) {
      const targetTime = emp.reminder_time || '08:05';
      if (currentHHMM < targetTime) continue;
      if (clockedToday.has(emp.id)) continue;
      if (await this.db.hasNotificationSent(emp.id, today, 'CLOCK_IN')) continue;

      const lockKey = `${emp.id}:${today}`;
      if (this.inFlightReminders.has(lockKey)) continue;
      this.inFlightReminders.add(lockKey);
      try {
        if (await this.db.hasNotificationSent(emp.id, today, 'CLOCK_IN')) continue;
        const elevenAm = now.set({ hour: 11, minute: 0, second: 0, millisecond: 0 });
        const ttlSeconds = Math.max(300, Math.round(elevenAm.diff(now, 'seconds').seconds));
        const pushRes = await this.push.sendToEmployee(
          emp.id,
          {
            title: `Wiscomex Klok — Hoi ${emp.name}`,
            body: 'Nog niet ingeklokt om 08:05. Tik om het inklokscherm te openen.',
            url: `/u/${emp.token}`,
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
    // Hard env kill-switch: if AUTO_EMAIL_ENABLED=false in env, never auto-send live emails
    const dbEnabled = (await this.db.getSetting('auto_email_enabled')) === 'true';
    const autoAllowed = (this.config.autoEmailEnabled && dbEnabled) || Boolean(this.config.dryRunRecipient);
    const recipient = (await this.db.getSetting('rinus_email')) || this.config.rinusEmail;
    if (!autoAllowed || (!recipient && !this.config.dryRunRecipient)) return 0;

    const startDt = DateTime.fromISO(this.config.reportsStartDate, { zone: this.config.timezone }).startOf('month');
    if (!startDt.isValid) return 0;

    const latestAllowed =
      now.day === 1 && now.hour < 7
        ? now.minus({ months: 2 }).startOf('month')
        : now.minus({ months: 1 }).startOf('month');

    if (startDt > latestAllowed) return 0;

    // Fetch existing report runs once instead of querying per month
    const runs = await this.db.listReportRuns(120);
    const byKey = new Map(runs.map((r) => [r.period_key, r]));

    let sent = 0;
    let cursor = startDt;
    while (cursor <= latestAllowed) {
      const monthKey = `${cursor.year}-${String(cursor.month).padStart(2, '0')}`;
      const existing = byKey.get(monthKey);
      const alreadyDone = existing?.status === 'SENT' || (existing?.status === 'FAILED' && existing.attempts >= 3);
      if (!alreadyDone) {
        const res = await this.sendMonthReport(cursor.year, cursor.month, {
          manual: false,
          now,
        });
        if (res.sent) sent += 1;
      }
      cursor = cursor.plus({ months: 1 });
    }

    return sent;
  }

  public async buildMonthReportData(year: number, month: number): Promise<{
    monthKey: string;
    monthLabel: string;
    reports: EmployeeMonthReport[];
    emailBody: string;
  }> {
    const first = DateTime.fromObject({ year, month, day: 1 }, { zone: this.config.timezone });
    const queryStart = first.toISODate()!;
    const queryEnd = first.endOf('month').toISODate()!;

    const [employees, allEntries] = await Promise.all([
      this.db.listEmployees(true),
      this.db.getAllEntriesForRange(queryStart, queryEnd),
    ]);

    const byUser = new Map<number, typeof allEntries>();
    for (const e of allEntries) {
      const list = byUser.get(e.user_id) ?? [];
      list.push(e);
      byUser.set(e.user_id, list);
    }

    const reports: EmployeeMonthReport[] = employees.map((employee) => ({
      employee,
      summary: buildMonthSummary(byUser.get(employee.id) ?? [], year, month, {
        tz: this.config.timezone,
        breakThresholdMin: employee.break_threshold_min,
        breakDurationMin: employee.break_duration_min,
      }),
    }));

    const monthKey = `${year}-${String(month).padStart(2, '0')}`;
    const monthLabel = reports[0]?.summary.monthLabel ?? monthKey;
    const emailBody = buildShortEmailBody(
      monthLabel,
      reports.map((r) => ({
        name: r.employee.name,
        workedDays: r.summary.workedDays,
        netMinutes: r.summary.totalNetMinutes,
        incompleteCount: r.summary.incompleteCount,
      }))
    );

    return { monthKey, monthLabel, reports, emailBody };
  }

  public async sendMonthReport(
    year: number,
    month: number,
    opts: { manual?: boolean; now?: DateTime } = {}
  ): Promise<{ sent: boolean; mode: 'resend' | 'outbox' | 'skipped' | 'failed'; error?: string }> {
    const monthKey = `${year}-${String(month).padStart(2, '0')}`;
    const lockKey = `MONTH:${monthKey}`;
    if (this.inFlightReports.has(lockKey)) {
      return { sent: false, mode: 'skipped' };
    }
    this.inFlightReports.add(lockKey);

    try {
      const now = opts.now ?? nowInTz(this.config.timezone);
      const monthEnd = DateTime.fromObject({ year, month, day: 1 }, { zone: this.config.timezone }).endOf('month');
      const isMonthFinished = now > monthEnd;

      const recipient =
        (await this.db.getSetting('rinus_email')) || this.config.rinusEmail || this.config.dryRunRecipient;

      if (!opts.manual) {
        const claimed = await this.db.claimAutoReport(monthKey, recipient || '(onbekend)');
        if (!claimed) return { sent: false, mode: 'skipped' };
      }

      const { monthLabel, reports, emailBody } = await this.buildMonthReportData(year, month);

      try {
        const pdf = await buildMonthReportPdf(reports, monthLabel, this.config.timezone);
        const res = await this.mailer.send({
          to: recipient,
          subject: `Wiscomex Urenoverzicht — ${monthLabel}`,
          text: emailBody,
          attachmentFilename: `wiscomex-uren-${monthKey}.pdf`,
          attachmentBuffer: pdf,
          idempotencyKey: opts.manual ? undefined : `wiscomex-month-${monthKey}`,
        });

        // Never mark outbox, dry-run, or unfinished months as final SENT (so real 1st-of-month mail still sends!)
        const status =
          res.mode === 'outbox'
            ? 'OUTBOX'
            : res.isDryRun || !isMonthFinished
              ? 'TEST'
              : 'SENT';

        await this.db.recordReportResult({
          periodKey: monthKey,
          status,
          recipient: res.recipient,
          pdfSha256: res.pdfSha256,
        });

        return { sent: true, mode: res.mode };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        await this.db.recordReportResult({
          periodKey: monthKey,
          status: 'FAILED',
          recipient: recipient || '(onbekend)',
          lastError: msg,
        });
        return { sent: false, mode: 'failed', error: msg };
      }
    } finally {
      this.inFlightReports.delete(lockKey);
    }
  }
}
