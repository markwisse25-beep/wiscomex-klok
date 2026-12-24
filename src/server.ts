import express, { type Request, type Response } from 'express';
import { DateTime } from 'luxon';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AppConfig } from './config.js';
import type { EmployeeRecord, KlokDb } from './db.js';
import { buildMonthReportPdf } from './pdf.js';
import { isValidPushEndpoint, type PushService } from './push.js';
import type { SchedulerService } from './scheduler.js';
import {
  buildMonthSummary,
  buildWeekSummary,
  calcDayMinutes,
  formatTimeHHMM,
  nowInTz,
} from './time-calc.js';
import { renderAdminHtml, renderClockHtml, renderLandingHtml } from './views.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, '..', 'public');

export interface ServerDeps {
  config: AppConfig;
  db: KlokDb;
  push: PushService;
  scheduler: SchedulerService;
  adminToken: string;
  liveMailConfigured: boolean;
}

function getBaseUrl(req: Request, config: AppConfig): string {
  if (config.publicBaseUrl && !config.publicBaseUrl.includes('localhost')) {
    return config.publicBaseUrl;
  }
  const proto = (req.headers['x-forwarded-proto'] as string)?.split(',')[0]?.trim() || req.protocol || 'http';
  const host = req.get('host');
  return host ? `${proto}://${host}` : config.publicBaseUrl;
}

async function buildEmployeeState(
  deps: ServerDeps,
  emp: EmployeeRecord,
  monthParam?: string
) {
  const { config, db, push } = deps;
  const now = nowInTz(config.timezone);
  const todayIso = now.toISODate()!;

  let viewYear = now.year;
  let viewMonth = now.month;
  if (monthParam) {
    const m = /^(\d{4})-(\d{2})$/.exec(monthParam);
    if (m) {
      const cand = DateTime.fromObject({ year: Number(m[1]), month: Number(m[2]), day: 1 }, { zone: config.timezone });
      if (cand.isValid) {
        viewYear = cand.year;
        viewMonth = cand.month;
      }
    }
  }

  const weekStart = now.startOf('week').toISODate()!;
  const weekEnd = now.endOf('week').toISODate()!;
  const monthStart = DateTime.fromObject({ year: viewYear, month: viewMonth, day: 1 }, { zone: config.timezone }).toISODate()!;
  const monthEnd = DateTime.fromObject({ year: viewYear, month: viewMonth, day: 1 }, { zone: config.timezone })
    .endOf('month')
    .toISODate()!;

  const rangeStart = weekStart < monthStart ? weekStart : monthStart;
  const rangeEnd = weekEnd > monthEnd ? weekEnd : monthEnd;

  const bundle = await db.getEmployeeStateBundle(emp.id, rangeStart, rangeEnd, now.toISO()!);

  const openEntry = bundle.entries.find((e) => e.status === 'OPEN') ?? null;
  const todayEntries = bundle.entries.filter((e) => e.work_date === todayIso);
  const completedToday = todayEntries.filter((e) => e.status === 'COMPLETED' && e.clock_out_at);
  const completedTodayCalc = calcDayMinutes(completedToday, {
    breakThresholdMin: emp.break_threshold_min,
    breakDurationMin: emp.break_duration_min,
  });

  // Calculate clocked-out gaps already taken today before an active open shift
  let completedGapsToday = 0;
  const sortedCompleted = [...completedToday].sort((a, b) => a.clock_in_at.localeCompare(b.clock_in_at));
  for (let i = 1; i < sortedCompleted.length; i++) {
    const prevEnd = DateTime.fromISO(sortedCompleted[i - 1].clock_out_at!, { setZone: true });
    const curStart = DateTime.fromISO(sortedCompleted[i].clock_in_at, { setZone: true });
    const gap = Math.round(curStart.diff(prevEnd, 'minutes').minutes);
    if (gap > 0) completedGapsToday += gap;
  }
  if (openEntry && sortedCompleted.length > 0) {
    const lastEnd = DateTime.fromISO(sortedCompleted[sortedCompleted.length - 1].clock_out_at!, { setZone: true });
    const openStart = DateTime.fromISO(openEntry.clock_in_at, { setZone: true });
    const gap = Math.round(openStart.diff(lastEnd, 'minutes').minutes);
    if (gap > 0) completedGapsToday += gap;
  }

  let status: 'NOT_CLOCKED_IN' | 'CLOCKED_IN' | 'CLOCKED_OUT' = 'NOT_CLOCKED_IN';
  let clockInLabel: string | null = null;
  let clockOutLabel: string | null = null;

  if (openEntry) {
    status = 'CLOCKED_IN';
    const earliestIn =
      sortedCompleted[0] && sortedCompleted[0].clock_in_at < openEntry.clock_in_at
        ? sortedCompleted[0].clock_in_at
        : openEntry.clock_in_at;
    clockInLabel = formatTimeHHMM(earliestIn, config.timezone);
  } else if (sortedCompleted.length > 0) {
    status = 'CLOCKED_OUT';
    clockInLabel = formatTimeHHMM(sortedCompleted[0].clock_in_at, config.timezone);
    clockOutLabel = formatTimeHHMM(sortedCompleted[sortedCompleted.length - 1].clock_out_at, config.timezone);
  }

  const weekEntries = bundle.entries.filter((e) => e.work_date >= weekStart && e.work_date <= weekEnd);
  const week = buildWeekSummary(weekEntries, now.weekYear, now.weekNumber, {
    tz: config.timezone,
    breakThresholdMin: emp.break_threshold_min,
    breakDurationMin: emp.break_duration_min,
  });

  const monthEntries = bundle.entries.filter((e) => e.work_date >= monthStart && e.work_date <= monthEnd);
  const month = buildMonthSummary(monthEntries, viewYear, viewMonth, {
    tz: config.timezone,
    breakThresholdMin: emp.break_threshold_min,
    breakDurationMin: emp.break_duration_min,
  });

  return {
    employee: {
      name: emp.name,
      breakThresholdMin: emp.break_threshold_min,
      breakDurationMin: emp.break_duration_min,
    },
    todayIso,
    todayLabel: now.setLocale('nl').toFormat('cccc d LLLL'),
    status,
    openEntry,
    today: {
      clockInLabel,
      clockOutLabel,
      grossMinutes: completedTodayCalc.grossMinutes,
      breakMinutes: completedTodayCalc.breakMinutes,
      netMinutes: completedTodayCalc.netMinutes,
      priorCompletedGrossMinutes: completedTodayCalc.grossMinutes,
      priorCompletedBreakMinutes: completedTodayCalc.breakMinutes,
      priorGapsMinutes: completedGapsToday,
      shiftCount: sortedCompleted.length + (openEntry ? 1 : 0),
      shiftsSummary:
        sortedCompleted.length > 1
          ? sortedCompleted
              .map((e) => `${formatTimeHHMM(e.clock_in_at, config.timezone)}–${formatTimeHHMM(e.clock_out_at, config.timezone)}`)
              .join(' + ')
          : null,
    },
    incompleteEntries: bundle.incompleteEntries.map((e) => ({
      id: e.id,
      workDate: e.work_date,
      clockInLabel: formatTimeHHMM(e.clock_in_at, config.timezone),
    })),
    week,
    month,
    vapidPublicKey: push.publicKey,
    pushSubscriptionsCount: bundle.pushEndpoints.length,
    registeredPushEndpoints: bundle.pushEndpoints,
  };
}

export function createApp(deps: ServerDeps): express.Express {
  const { config, db, push, scheduler, adminToken, liveMailConfigured } = deps;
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

  // Personal employee PWA page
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

  app.get('/api/u/:token/state', async (req: Request, res: Response) => {
    const emp = await db.getEmployeeByToken(String(req.params.token));
    if (!emp) {
      res.status(404).json({ error: 'Niet gevonden' });
      return;
    }
    const monthParam = typeof req.query.month === 'string' ? req.query.month : undefined;
    res.json(await buildEmployeeState(deps, emp, monthParam));
  });

  app.post('/api/u/:token/clock-in', async (req: Request, res: Response) => {
    const emp = await db.getEmployeeByToken(String(req.params.token));
    if (!emp) {
      res.status(404).json({ error: 'Niet gevonden' });
      return;
    }
    const result = await db.clockIn(emp.id);
    const state = await buildEmployeeState(deps, emp);
    res.json({ ok: true, ...result, state });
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
    const state = await buildEmployeeState(deps, emp);
    res.json({ ok: true, ...result, state });
  });

  app.post('/api/u/:token/reopen', async (req: Request, res: Response) => {
    const emp = await db.getEmployeeByToken(String(req.params.token));
    if (!emp) {
      res.status(404).json({ error: 'Niet gevonden' });
      return;
    }
    const reopened = await db.reopenTodayShift(emp.id);
    if (!reopened) {
      res.status(400).json({ error: 'Geen afgeronde dienst van vandaag gevonden' });
      return;
    }
    const state = await buildEmployeeState(deps, emp);
    res.json({ ok: true, entry: reopened, state });
  });

  app.post('/api/u/:token/day', async (req: Request, res: Response) => {
    const emp = await db.getEmployeeByToken(String(req.params.token));
    if (!emp) {
      res.status(404).json({ error: 'Niet gevonden' });
      return;
    }
    try {
      const { workDate, clockInHHMM, clockOutHHMM, note, month } = (req.body ?? {}) as {
        workDate?: string;
        clockInHHMM?: string;
        clockOutHHMM?: string;
        note?: string;
        month?: string;
      };
      const entry = await db.saveDayManual(
        emp.id,
        String(workDate ?? ''),
        String(clockInHHMM ?? ''),
        String(clockOutHHMM ?? ''),
        note
      );
      const state = await buildEmployeeState(deps, emp, month);
      res.json({ ok: true, entry, state });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Fout' });
    }
  });

  app.delete('/api/u/:token/day/:workDate', async (req: Request, res: Response) => {
    const emp = await db.getEmployeeByToken(String(req.params.token));
    if (!emp) {
      res.status(404).json({ error: 'Niet gevonden' });
      return;
    }
    const workDate = String(req.params.workDate);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(workDate)) {
      res.status(400).json({ error: 'Ongeldige datum' });
      return;
    }
    await db.deleteDayEntries(emp.id, workDate);
    const monthParam = typeof req.query.month === 'string' ? req.query.month : undefined;
    const state = await buildEmployeeState(deps, emp, monthParam);
    res.json({ ok: true, state });
  });

  app.post('/api/u/:token/shift', async (req: Request, res: Response) => {
    const emp = await db.getEmployeeByToken(String(req.params.token));
    if (!emp) {
      res.status(404).json({ error: 'Niet gevonden' });
      return;
    }
    try {
      const { entryId, workDate, clockInHHMM, clockOutHHMM, note, month } = (req.body ?? {}) as {
        entryId?: number | null;
        workDate?: string;
        clockInHHMM?: string;
        clockOutHHMM?: string | null;
        note?: string;
        month?: string;
      };
      const entry = await db.saveShiftManual({
        userId: emp.id,
        entryId: entryId ? Number(entryId) : null,
        workDate: String(workDate ?? ''),
        clockInHHMM: String(clockInHHMM ?? ''),
        clockOutHHMM: clockOutHHMM == null ? '' : String(clockOutHHMM),
        note,
      });
      const state = await buildEmployeeState(deps, emp, month);
      res.json({ ok: true, entry, state });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Fout' });
    }
  });

  app.delete('/api/u/:token/shift/:entryId', async (req: Request, res: Response) => {
    const emp = await db.getEmployeeByToken(String(req.params.token));
    if (!emp) {
      res.status(404).json({ error: 'Niet gevonden' });
      return;
    }
    const entryId = Number(req.params.entryId);
    if (!Number.isInteger(entryId) || entryId <= 0) {
      res.status(400).json({ error: 'Ongeldige shift' });
      return;
    }
    await db.deleteShift(emp.id, entryId);
    const monthParam = typeof req.query.month === 'string' ? req.query.month : undefined;
    const state = await buildEmployeeState(deps, emp, monthParam);
    res.json({ ok: true, state });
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
      const state = await buildEmployeeState(deps, emp);
      res.json({ ok: true, entry: updated, state });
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

  // Admin
  function requireAdmin(req: Request, res: Response): boolean {
    if (String(req.params.adminToken) !== adminToken) {
      res.status(404).type('text/plain').send('Niet gevonden');
      return false;
    }
    return true;
  }

  app.get('/admin/:adminToken', (req: Request, res: Response) => {
    if (!requireAdmin(req, res)) return;
    const now = nowInTz(config.timezone);
    // In the first 10 days of a month, default the picker to the previous (just-finished) month!
    const defaultDt = now.day <= 10 ? now.minus({ months: 1 }) : now;
    res.type('html').send(renderAdminHtml({ adminToken, defaultMonth: defaultDt.toFormat('yyyy-MM') }));
  });

  app.get('/api/admin/:adminToken/overview', async (req: Request, res: Response) => {
    if (!requireAdmin(req, res)) return;
    const now = nowInTz(config.timezone);
    const todayIso = now.toISODate()!;
    const weekStart = now.startOf('week').toISODate()!;
    const weekEnd = now.endOf('week').toISODate()!;
    const baseUrl = getBaseUrl(req, config);

    const bundle = await db.getAdminOverviewBundle(weekStart, weekEnd, now.toISO()!);

    const entriesByUser = new Map<number, typeof bundle.weekEntries>();
    for (const e of bundle.weekEntries) {
      const arr = entriesByUser.get(e.user_id) ?? [];
      arr.push(e);
      entriesByUser.set(e.user_id, arr);
    }
    const openByUser = new Map(bundle.openEntries.map((e) => [e.user_id, e]));

    const employees = bundle.employees.map((emp) => {
      const empWeek = entriesByUser.get(emp.id) ?? [];
      const open = openByUser.get(emp.id) ?? null;
      const todayCompleted = empWeek.filter((e) => e.work_date === todayIso && e.status === 'COMPLETED' && e.clock_out_at);
      const todayCalc = calcDayMinutes(todayCompleted, {
        breakThresholdMin: emp.break_threshold_min,
        breakDurationMin: emp.break_duration_min,
      });

      const week = buildWeekSummary(empWeek, now.weekYear, now.weekNumber, {
        tz: config.timezone,
        breakThresholdMin: emp.break_threshold_min,
        breakDurationMin: emp.break_duration_min,
      });

      let todayStatus: 'NONE' | 'CLOCKED_IN' | 'CLOCKED_OUT' = 'NONE';
      let todayClockIn: string | null = null;
      if (open) {
        todayStatus = 'CLOCKED_IN';
        todayClockIn = formatTimeHHMM(open.clock_in_at, config.timezone);
      } else if (todayCompleted.length > 0) {
        todayStatus = 'CLOCKED_OUT';
      }

      return {
        id: emp.id,
        name: emp.name,
        token: emp.token,
        personalUrl: `${baseUrl}/u/${emp.token}`,
        todayStatus,
        todayClockIn,
        todayNetMinutes: todayCalc.netMinutes,
        weekNetMinutes: week.totalNetMinutes,
        pushCount: bundle.pushCounts.get(emp.id) ?? 0,
      };
    });

    res.json({
      employees,
      settings: {
        rinusEmail: bundle.settings.get('rinus_email') || config.rinusEmail,
        autoEmailEnabled: config.autoEmailEnabled && bundle.settings.get('auto_email_enabled') === 'true',
        autoEmailEnvLocked: !config.autoEmailEnabled,
        liveMailConfigured,
      },
      reportRuns: bundle.reportRuns,
    });
  });

  app.post('/api/admin/:adminToken/employees', async (req: Request, res: Response) => {
    if (!requireAdmin(req, res)) return;
    const { name, email } = (req.body ?? {}) as { name?: string; email?: string };
    if (!name || !name.trim()) {
      res.status(400).json({ error: 'Naam is verplicht' });
      return;
    }
    const created = await db.createEmployee({ name: name.trim(), email: email ?? '' });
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

  app.post('/api/admin/:adminToken/clear-test-data', async (req: Request, res: Response) => {
    if (!requireAdmin(req, res)) return;
    await db.clearTestData();
    res.json({ ok: true });
  });

  function parseValidMonth(raw: string): { year: number; month: number } | null {
    const match = /^(\d{4})-(\d{2})$/.exec(raw);
    if (!match) return null;
    const year = Number(match[1]);
    const month = Number(match[2]);
    if (!DateTime.fromObject({ year, month, day: 1 }, { zone: config.timezone }).isValid) return null;
    return { year, month };
  }

  app.get('/api/admin/:adminToken/report/month/:ym.pdf', async (req: Request, res: Response) => {
    if (!requireAdmin(req, res)) return;
    const parsed = parseValidMonth(String(req.params.ym));
    if (!parsed) {
      res.status(400).type('text/plain').send('Ongeldige maand (gebruik JJJJ-MM)');
      return;
    }
    const { monthKey, monthLabel, reports } = await scheduler.buildMonthReportData(parsed.year, parsed.month);
    const pdf = await buildMonthReportPdf(reports, monthLabel, config.timezone);
    res.setHeader('Content-Disposition', `attachment; filename="wiscomex-uren-${monthKey}.pdf"`);
    res.type('application/pdf').send(pdf);
  });

  app.get('/api/admin/:adminToken/report/month/:ym/mailto', async (req: Request, res: Response) => {
    if (!requireAdmin(req, res)) return;
    const parsed = parseValidMonth(String(req.params.ym));
    if (!parsed) {
      res.status(400).json({ error: 'Ongeldige maand' });
      return;
    }
    const { monthLabel, emailBody } = await scheduler.buildMonthReportData(parsed.year, parsed.month);
    const to = (await db.getSetting('rinus_email')) || config.rinusEmail || '';
    const subject = `Wiscomex Urenoverzicht — ${monthLabel}`;
    const mailto = `mailto:${encodeURIComponent(to)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(emailBody)}`;
    res.json({ ok: true, to, subject, body: emailBody, mailto });
  });

  app.post('/api/admin/:adminToken/report/month/:ym/send', async (req: Request, res: Response) => {
    if (!requireAdmin(req, res)) return;
    const parsed = parseValidMonth(String(req.params.ym));
    if (!parsed) {
      res.status(400).json({ error: 'Ongeldige maand' });
      return;
    }
    const result = await scheduler.sendMonthReport(parsed.year, parsed.month, { manual: true });
    res.json({ ok: result.sent, mode: result.mode, error: result.error });
  });

  return app;
}
