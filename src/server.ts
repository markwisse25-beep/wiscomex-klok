import express, { type Request, type Response } from 'express';
import { DateTime } from 'luxon';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AppConfig } from './config.js';
import type { KlokDb } from './db.js';
import type { MailerService } from './mailer.js';
import { buildMonthReportPdf, buildWeekReportPdf } from './pdf.js';
import { isValidPushEndpoint, type PushService } from './push.js';
import type { SchedulerService } from './scheduler.js';
import { buildWeekSummary, calcShiftMinutes, formatTimeHHMM, nowInTz } from './time-calc.js';
import { renderAdminHtml, renderClockHtml, renderLandingHtml } from './views.js';
import { buildWindowsInstallCmd, buildWindowsUninstallCmd } from './windows-installer.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, '..', 'public');

export interface ServerDeps {
  config: AppConfig;
  db: KlokDb;
  push: PushService;
  mailer: MailerService;
  scheduler: SchedulerService;
  adminToken: string;
}

function getBaseUrl(req: Request, config: AppConfig): string {
  if (config.publicBaseUrl && !config.publicBaseUrl.includes('localhost')) {
    return config.publicBaseUrl;
  }
  const proto = (req.headers['x-forwarded-proto'] as string)?.split(',')[0]?.trim() || req.protocol || 'http';
  const host = req.get('host');
  return host ? `${proto}://${host}` : config.publicBaseUrl;
}

export function createApp(deps: ServerDeps): express.Express {
  const { config, db, push, scheduler, adminToken } = deps;
  const app = express();
  app.set('trust proxy', true);
  app.use(express.json());
  app.use(express.static(PUBLIC_DIR));

  app.get('/', (_req: Request, res: Response) => {
    res.type('html').send(renderLandingHtml());
  });

  app.get('/api/health', async (_req: Request, res: Response) => {
    const failedReports = (await db.listReportRuns(10)).filter((r) => r.status === 'FAILED').length;
    res.json({
      ok: true,
      timezone: config.timezone,
      lastSchedulerTick: scheduler.lastTickAt,
      failedReports,
    });
  });

  // External wake-up trigger (e.g. GitHub Actions at 08:05 workdays on Render Free)
  app.get('/api/cron/tick', async (req: Request, res: Response) => {
    if (config.cronSecret) {
      const provided = String(req.headers['x-cron-secret'] ?? req.query.secret ?? '');
      if (provided !== config.cronSecret) {
        res.status(401).json({ error: 'Unauthorized' });
        return;
      }
    }
    const result = await scheduler.tick();
    res.json({ ok: true, ...result });
  });

  app.get('/u/:token', async (req: Request, res: Response) => {
    const emp = await db.getEmployeeByToken(String(req.params.token));
    if (!emp) {
      res.status(404).type('text/plain').send('Persoonlijke inkloklink niet gevonden.');
      return;
    }
    res.type('html').send(renderClockHtml({ employeeName: emp.name, token: emp.token }));
  });

  app.get('/u/:token/manifest.webmanifest', async (req: Request, res: Response) => {
    const emp = await db.getEmployeeByToken(String(req.params.token));
    if (!emp) {
      res.status(404).json({ error: 'Niet gevonden' });
      return;
    }
    res.type('application/manifest+json').json({
      name: `Wiscomex Klok — ${emp.name}`,
      short_name: `Klok ${emp.name}`,
      start_url: `/u/${emp.token}`,
      scope: '/',
      display: 'standalone',
      background_color: '#f1f5f9',
      theme_color: '#0f291e',
      icons: [
        { src: '/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any maskable' },
        { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any maskable' },
      ],
    });
  });

  app.get('/u/:token/install-windows.cmd', async (req: Request, res: Response) => {
    const emp = await db.getEmployeeByToken(String(req.params.token));
    if (!emp) {
      res.status(404).type('text/plain').send('Niet gevonden');
      return;
    }
    const personalUrl = `${getBaseUrl(req, config)}/u/${emp.token}`;
    const cmd = buildWindowsInstallCmd({ employeeName: emp.name, personalUrl });
    const safeFile = emp.name.replace(/[^a-zA-Z0-9_-]/g, '') || 'Medewerker';
    res.setHeader('Content-Disposition', `attachment; filename="Wiscomex-Klok-${safeFile}.cmd"`);
    res.type('text/plain; charset=utf-8').send(cmd);
  });

  app.get('/u/:token/uninstall-windows.cmd', async (req: Request, res: Response) => {
    const emp = await db.getEmployeeByToken(String(req.params.token));
    if (!emp) {
      res.status(404).type('text/plain').send('Niet gevonden');
      return;
    }
    const cmd = buildWindowsUninstallCmd({ employeeName: emp.name });
    res.setHeader('Content-Disposition', `attachment; filename="Verwijder-Wiscomex-Klok.cmd"`);
    res.type('text/plain; charset=utf-8').send(cmd);
  });

  app.get('/api/u/:token/state', async (req: Request, res: Response) => {
    const emp = await db.getEmployeeByToken(String(req.params.token));
    if (!emp) {
      res.status(404).json({ error: 'Niet gevonden' });
      return;
    }
    await db.sweepStaleEntries();
    const now = nowInTz(config.timezone);
    const todayIso = now.toISODate()!;
    const openEntry = await db.getOpenEntry(emp.id);
    const todayEntries = await db.getEntriesForDate(emp.id, todayIso);
    const incompleteEntries = (await db.getIncompleteEntries(emp.id)).map((e) => ({
      id: e.id,
      workDate: e.work_date,
      clockInLabel: formatTimeHHMM(e.clock_in_at, config.timezone),
    }));

    const weekStart = now.startOf('week').toISODate()!;
    const weekEnd = now.endOf('week').toISODate()!;
    const weekEntries = await db.getEntriesForRange(emp.id, weekStart, weekEnd);
    const week = buildWeekSummary(weekEntries, now.weekYear, now.weekNumber, {
      tz: config.timezone,
      weeklyContractHours: emp.weekly_hours,
      breakThresholdMin: emp.break_threshold_min,
      breakDurationMin: emp.break_duration_min,
    });

    let status: 'NOT_CLOCKED_IN' | 'CLOCKED_IN' | 'CLOCKED_OUT' = 'NOT_CLOCKED_IN';
    let todayGross = 0;
    let todayBreak = 0;
    let todayNet = 0;
    let clockInLabel: string | null = null;
    let clockOutLabel: string | null = null;

    if (openEntry) {
      status = 'CLOCKED_IN';
      clockInLabel = formatTimeHHMM(openEntry.clock_in_at, config.timezone);
    } else if (todayEntries.length > 0) {
      const completed = todayEntries.filter((e) => e.status === 'COMPLETED' && e.clock_out_at);
      if (completed.length > 0) {
        status = 'CLOCKED_OUT';
        clockInLabel = formatTimeHHMM(completed[0].clock_in_at, config.timezone);
        clockOutLabel = formatTimeHHMM(completed[completed.length - 1].clock_out_at, config.timezone);
        for (const e of completed) {
          const c = calcShiftMinutes(e.clock_in_at, e.clock_out_at!, {
            breakThresholdMin: emp.break_threshold_min,
            breakDurationMin: emp.break_duration_min,
            breakOverrideMin: e.break_minutes,
          });
          todayGross += c.grossMinutes;
          todayBreak += c.breakMinutes;
          todayNet += c.netMinutes;
        }
      }
    }

    const pushSubs = await db.listPushSubscriptions(emp.id);

    res.json({
      employee: {
        name: emp.name,
        weeklyHours: emp.weekly_hours,
        breakThresholdMin: emp.break_threshold_min,
        breakDurationMin: emp.break_duration_min,
      },
      todayLabel: now.setLocale('nl').toFormat('cccc d LLLL'),
      status,
      openEntry,
      today: {
        clockInLabel,
        clockOutLabel,
        grossMinutes: todayGross,
        breakMinutes: todayBreak,
        netMinutes: todayNet,
      },
      incompleteEntries,
      week,
      vapidPublicKey: push.publicKey,
      pushSubscriptionsCount: pushSubs.length,
      registeredPushEndpoints: pushSubs.map((s) => s.endpoint),
    });
  });

  app.post('/api/u/:token/clock-in', async (req: Request, res: Response) => {
    const emp = await db.getEmployeeByToken(String(req.params.token));
    if (!emp) {
      res.status(404).json({ error: 'Niet gevonden' });
      return;
    }
    const result = await db.clockIn(emp.id);
    res.json({ ok: true, ...result });
  });

  app.post('/api/u/:token/clock-out', async (req: Request, res: Response) => {
    const emp = await db.getEmployeeByToken(String(req.params.token));
    if (!emp) {
      res.status(404).json({ error: 'Niet gevonden' });
      return;
    }
    const result = await db.clockOut(emp.id);
    if (!result.entry) {
      res.status(400).json({ error: 'Je bent op dit moment niet ingeklokt' });
      return;
    }
    res.json({ ok: true, ...result });
  });

  app.post('/api/u/:token/fix-incomplete', async (req: Request, res: Response) => {
    const emp = await db.getEmployeeByToken(String(req.params.token));
    if (!emp) {
      res.status(404).json({ error: 'Niet gevonden' });
      return;
    }
    try {
      const { entryId, clockOutHHMM, note } = (req.body ?? {}) as {
        entryId: number;
        clockOutHHMM: string;
        note?: string;
      };
      const updated = await db.fixIncompleteEntry(emp.id, Number(entryId), String(clockOutHHMM ?? ''), note);
      res.json({ ok: true, entry: updated });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Fout' });
    }
  });

  app.post('/api/u/:token/push/subscribe', async (req: Request, res: Response) => {
    const emp = await db.getEmployeeByToken(String(req.params.token));
    if (!emp) {
      res.status(404).json({ error: 'Niet gevonden' });
      return;
    }
    const { endpoint, keys } = (req.body ?? {}) as {
      endpoint?: string;
      keys?: { p256dh?: string; auth?: string };
    };
    if (!endpoint || !keys?.p256dh || !keys?.auth || !isValidPushEndpoint(endpoint)) {
      res.status(400).json({ error: 'Ongeldige push-subscription' });
      return;
    }
    await db.savePushSubscription(emp.id, {
      endpoint,
      p256dh: keys.p256dh,
      auth: keys.auth,
    });
    res.json({ ok: true });
  });

  app.post('/api/u/:token/push/test', async (req: Request, res: Response) => {
    const emp = await db.getEmployeeByToken(String(req.params.token));
    if (!emp) {
      res.status(404).json({ error: 'Niet gevonden' });
      return;
    }
    const result = await push.sendToEmployee(emp.id, {
      title: `Wiscomex Klok — Test voor ${emp.name}`,
      body: 'Gelukt! Tik op deze melding om je inklokscherm te openen.',
      url: `/u/${emp.token}`,
    });
    if (result.sent === 0) {
      res.status(400).json({ error: 'Geen actieve melding-koppeling' });
      return;
    }
    res.json({ ok: true, ...result });
  });

  function requireAdmin(req: Request, res: Response): boolean {
    if (String(req.params.adminToken) !== adminToken) {
      res.status(404).type('text/plain').send('Niet gevonden');
      return false;
    }
    return true;
  }

  app.get('/admin/:adminToken', (req: Request, res: Response) => {
    if (!requireAdmin(req, res)) return;
    const currentMonth = nowInTz(config.timezone).toFormat('yyyy-MM');
    res.type('html').send(renderAdminHtml({ adminToken, currentMonth }));
  });

  app.get('/api/admin/:adminToken/overview', async (req: Request, res: Response) => {
    if (!requireAdmin(req, res)) return;
    await db.sweepStaleEntries();
    const now = nowInTz(config.timezone);
    const todayIso = now.toISODate()!;
    const weekStart = now.startOf('week').toISODate()!;
    const weekEnd = now.endOf('week').toISODate()!;
    const baseUrl = getBaseUrl(req, config);

    const activeEmps = await db.listEmployees(true);
    const employees = [];
    for (const emp of activeEmps) {
      const open = await db.getOpenEntry(emp.id);
      const todayEntries = await db.getEntriesForDate(emp.id, todayIso);
      const weekEntries = await db.getEntriesForRange(emp.id, weekStart, weekEnd);
      const week = buildWeekSummary(weekEntries, now.weekYear, now.weekNumber, {
        tz: config.timezone,
        weeklyContractHours: emp.weekly_hours,
        breakThresholdMin: emp.break_threshold_min,
        breakDurationMin: emp.break_duration_min,
      });

      let todayStatus: 'NONE' | 'CLOCKED_IN' | 'CLOCKED_OUT' = 'NONE';
      let todayClockIn: string | null = null;
      let todayNetMinutes = 0;

      if (open) {
        todayStatus = 'CLOCKED_IN';
        todayClockIn = formatTimeHHMM(open.clock_in_at, config.timezone);
      } else {
        const completed = todayEntries.filter((e) => e.status === 'COMPLETED' && e.clock_out_at);
        if (completed.length > 0) {
          todayStatus = 'CLOCKED_OUT';
          for (const e of completed) {
            todayNetMinutes += calcShiftMinutes(e.clock_in_at, e.clock_out_at!, {
              breakThresholdMin: emp.break_threshold_min,
              breakDurationMin: emp.break_duration_min,
              breakOverrideMin: e.break_minutes,
            }).netMinutes;
          }
        }
      }

      employees.push({
        id: emp.id,
        name: emp.name,
        weeklyHours: emp.weekly_hours,
        token: emp.token,
        personalUrl: `${baseUrl}/u/${emp.token}`,
        todayStatus,
        todayClockIn,
        todayNetMinutes,
        weekNetMinutes: week.totalNetMinutes,
        pushCount: (await db.listPushSubscriptions(emp.id)).length,
      });
    }

    res.json({
      employees,
      settings: {
        rinusEmail: (await db.getSetting('rinus_email')) || config.rinusEmail,
        autoEmailEnabled: (await db.getSetting('auto_email_enabled')) === 'true',
      },
      reportRuns: await db.listReportRuns(15),
    });
  });

  app.post('/api/admin/:adminToken/employees', async (req: Request, res: Response) => {
    if (!requireAdmin(req, res)) return;
    const { name, email, weeklyHours } = (req.body ?? {}) as {
      name?: string;
      email?: string;
      weeklyHours?: number;
    };
    if (!name || !name.trim()) {
      res.status(400).json({ error: 'Naam is verplicht' });
      return;
    }
    const created = await db.createEmployee({
      name: name.trim(),
      email: email ?? '',
      weeklyHours: Number(weeklyHours) || 40,
    });
    res.status(201).json({ ok: true, employee: created });
  });

  app.post('/api/admin/:adminToken/settings', async (req: Request, res: Response) => {
    if (!requireAdmin(req, res)) return;
    const { rinusEmail, autoEmailEnabled } = (req.body ?? {}) as {
      rinusEmail?: string;
      autoEmailEnabled?: boolean;
    };
    if (typeof rinusEmail === 'string') {
      await db.setSetting('rinus_email', rinusEmail.trim());
    }
    if (typeof autoEmailEnabled === 'boolean') {
      await db.setSetting('auto_email_enabled', autoEmailEnabled ? 'true' : 'false');
    }
    res.json({ ok: true });
  });

  app.get('/api/admin/:adminToken/report/month/:ym.pdf', async (req: Request, res: Response) => {
    if (!requireAdmin(req, res)) return;
    const match = /^(\d{4})-(\d{2})$/.exec(String(req.params.ym));
    if (!match) {
      res.status(400).type('text/plain').send('Gebruik formaat JJJJ-MM');
      return;
    }
    const year = Number(match[1]);
    const month = Number(match[2]);
    if (!DateTime.fromObject({ year, month, day: 1 }, { zone: config.timezone }).isValid) {
      res.status(400).type('text/plain').send('Ongeldige maand');
      return;
    }
    const { monthKey, monthLabel, reports } = await scheduler.buildMonthReportData(year, month);
    const pdf = await buildMonthReportPdf(reports, monthLabel, config.timezone);
    res.setHeader('Content-Disposition', `attachment; filename="wiscomex-uren-${monthKey}.pdf"`);
    res.type('application/pdf').send(pdf);
  });

  app.get('/api/admin/:adminToken/report/week/:yw.pdf', async (req: Request, res: Response) => {
    if (!requireAdmin(req, res)) return;
    const match = /^(\d{4})-W(\d{2})$/.exec(String(req.params.yw));
    if (!match) {
      res.status(400).type('text/plain').send('Gebruik formaat JJJJ-WXX');
      return;
    }
    const isoYear = Number(match[1]);
    const isoWeek = Number(match[2]);
    if (
      !DateTime.fromObject({ weekYear: isoYear, weekNumber: isoWeek, weekday: 1 }, { zone: config.timezone }).isValid
    ) {
      res.status(400).type('text/plain').send('Ongeldige week');
      return;
    }
    const { weekKey, reports } = await scheduler.buildWeekReportData(isoYear, isoWeek);
    const pdf = await buildWeekReportPdf(reports, weekKey, config.timezone);
    res.setHeader('Content-Disposition', `attachment; filename="wiscomex-week-${weekKey}.pdf"`);
    res.type('application/pdf').send(pdf);
  });

  app.post('/api/admin/:adminToken/report/month/:ym/send', async (req: Request, res: Response) => {
    if (!requireAdmin(req, res)) return;
    const match = /^(\d{4})-(\d{2})$/.exec(String(req.params.ym));
    if (!match) {
      res.status(400).json({ error: 'Gebruik formaat JJJJ-MM' });
      return;
    }
    const year = Number(match[1]);
    const month = Number(match[2]);
    if (!DateTime.fromObject({ year, month, day: 1 }, { zone: config.timezone }).isValid) {
      res.status(400).json({ error: 'Ongeldige maand' });
      return;
    }
    const ok = await scheduler.sendMonthReport(year, month, true);
    res.json({ ok });
  });

  return app;
}
