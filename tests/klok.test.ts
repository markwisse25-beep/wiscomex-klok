import { describe, it, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { loadConfig, type AppConfig } from '../src/config.js';
import { KlokDb, type EmployeeRecord } from '../src/db.js';
import { MailerService, type MailPayload, type MailResult } from '../src/mailer.js';
import { PushService } from '../src/push.js';
import { SchedulerService } from '../src/scheduler.js';
import { createApp } from '../src/server.js';
import {
  buildMonthSummary,
  buildWeekSummary,
  calcShiftMinutes,
  formatMinutes,
  nowInTz,
} from '../src/time-calc.js';

const TZ = 'Europe/Amsterdam';

interface Ctx {
  dir: string;
  config: AppConfig;
  db: KlokDb;
  mark: EmployeeRecord;
  andries: EmployeeRecord;
  adminToken: string;
}

async function setup(overrides: Partial<AppConfig> = {}): Promise<Ctx> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'klok-test-'));
  const config = loadConfig({
    port: 3080,
    publicBaseUrl: 'http://localhost:3080',
    timezone: TZ,
    dbPath: path.join(dir, 'klok.db'),
    tursoUrl: '',
    tursoAuthToken: '',
    outboxDir: path.join(dir, 'outbox'),
    adminToken: 'admin-test',
    cronSecret: '',
    seedEmployees: [
      { name: 'Mark', email: '' },
      { name: 'Andries', email: '' },
    ],
    autoEmailEnabled: false,
    weeklyEmailEnabled: false,
    rinusEmail: 'rinus@example.invalid',
    dryRunRecipient: '',
    adminAlertEmail: '',
    reportsStartDate: '2026-12-01',
    smtp: { host: '', port: 587, secure: false, user: '', pass: '', from: 'klok@example.invalid' },
    vapidSubject: 'mailto:test@example.invalid',
    vapidPublicKey: '',
    vapidPrivateKey: '',
    ...overrides,
  });
  const db = new KlokDb(config.dbPath, config.timezone);
  const { adminToken } = await db.initDefaults(config);
  const [mark, andries] = await db.listEmployees(true);
  return { dir, config, db, mark, andries, adminToken };
}

function teardown(ctx: Ctx): void {
  ctx.db.close();
  fs.rmSync(ctx.dir, { recursive: true, force: true });
}

class FakePush extends PushService {
  public calls: Array<{ userId: number; url: string }> = [];
  public result = { sent: 1, failed: 0 };
  public delayMs = 0;

  public override async sendToEmployee(userId: number, payload: { title: string; body: string; url: string }) {
    this.calls.push({ userId, url: payload.url });
    if (this.delayMs) await new Promise((r) => setTimeout(r, this.delayMs));
    return { ...this.result };
  }
}

class FakeMailer extends MailerService {
  public calls: MailPayload[] = [];
  public fail = false;
  public delayMs = 0;

  public override async send(payload: MailPayload): Promise<MailResult> {
    this.calls.push(payload);
    if (this.delayMs) await new Promise((r) => setTimeout(r, this.delayMs));
    if (this.fail) throw new Error('SMTP down');
    return { mode: 'outbox', recipient: payload.to, pdfSha256: 'test' };
  }
}

async function scheduling(ctx: Ctx) {
  const push = new FakePush(ctx.db, ctx.config);
  await push.init();
  const mailer = new FakeMailer(ctx.config);
  const scheduler = new SchedulerService(ctx.db, ctx.config, push, mailer);
  return { push, mailer, scheduler };
}

async function addDay(db: KlokDb, userId: number, date: string, from: string, to: string, offset = '+01:00') {
  return db.insertCompletedEntryForTest({
    userId,
    workDate: date,
    clockInIso: `${date}T${from}:00${offset}`,
    clockOutIso: `${date}T${to}:00${offset}`,
  });
}

const weekOpts = { tz: TZ, weeklyContractHours: 40 };

// ---------------------------------------------------------------------------
describe('1-2. Rekenregels dienst en automatische pauze', () => {
  let ctx: Ctx;
  beforeEach(async () => {
    ctx = await setup();
  });
  afterEach(() => teardown(ctx));

  it('standaard dag 08:00–17:00 → 540 bruto, 60 pauze, 480 netto (8:00)', async () => {
    await ctx.db.clockIn(ctx.mark.id, '2026-12-14T08:00:00+01:00');
    const { entry, calc } = await ctx.db.clockOut(ctx.mark.id, '2026-12-14T17:00:00+01:00');
    assert.deepEqual(calc, { grossMinutes: 540, breakMinutes: 60, netMinutes: 480 });
    assert.equal(entry?.status, 'COMPLETED');
    assert.equal(entry?.break_minutes, 60);
    assert.equal(entry?.work_date, '2026-12-14');
    assert.equal(formatMinutes(calc!.netMinutes), '8:00');
  });

  it('korte dienst 08:00–12:00 → 0 pauze, 240 netto', async () => {
    await ctx.db.clockIn(ctx.mark.id, '2026-12-14T08:00:00+01:00');
    const { calc } = await ctx.db.clockOut(ctx.mark.id, '2026-12-14T12:00:00+01:00');
    assert.deepEqual(calc, { grossMinutes: 240, breakMinutes: 0, netMinutes: 240 });
  });

  it('grenswaarde: exact 5,5 u → geen pauze; 5,5 u + 1 min → 60 min pauze', () => {
    const at = (to: string) => calcShiftMinutes('2026-12-14T08:00:00+01:00', `2026-12-14T${to}:00+01:00`);
    assert.deepEqual(at('13:30'), { grossMinutes: 330, breakMinutes: 0, netMinutes: 330 });
    assert.deepEqual(at('13:31'), { grossMinutes: 331, breakMinutes: 60, netMinutes: 271 });
  });

  it('pauze-override wordt begrensd op 0..bruto; negatieve duur wordt 0', () => {
    const a = '2026-12-14T08:00:00+01:00';
    const b = '2026-12-14T09:00:00+01:00';
    assert.equal(calcShiftMinutes(a, b, { breakOverrideMin: 500 }).netMinutes, 0);
    assert.equal(calcShiftMinutes(a, b, { breakOverrideMin: -5 }).breakMinutes, 0);
    assert.deepEqual(calcShiftMinutes(b, a), { grossMinutes: 0, breakMinutes: 0, netMinutes: 0 });
  });

  it('dubbel inklokken geeft bestaande dienst terug; uitklokken zonder dienst doet niets', async () => {
    const first = await ctx.db.clockIn(ctx.mark.id, '2026-12-14T08:00:00+01:00');
    const second = await ctx.db.clockIn(ctx.mark.id, '2026-12-14T08:30:00+01:00');
    assert.equal(second.alreadyOpen, true);
    assert.equal(second.entry.id, first.entry.id);
    assert.equal((await ctx.db.clockOut(ctx.andries.id, '2026-12-14T17:00:00+01:00')).entry, null);
  });
});

// ---------------------------------------------------------------------------
describe('3. Zomer-/wintertijd (Europe/Amsterdam, 2026)', () => {
  let ctx: Ctx;
  beforeEach(async () => {
    ctx = await setup();
  });
  afterEach(() => teardown(ctx));

  it('29 maart: 01:00 → 04:00 wandklok = 120 echte minuten', async () => {
    await ctx.db.clockIn(ctx.mark.id, '2026-03-29T00:00:00Z');
    const { calc, entry } = await ctx.db.clockOut(ctx.mark.id, '2026-03-29T02:00:00Z');
    assert.equal(calc?.grossMinutes, 120);
    assert.match(entry!.clock_in_at, /T01:00.*\+01:00$/);
    assert.match(entry!.clock_out_at!, /T04:00.*\+02:00$/);
  });

  it('25 oktober: 01:00 → 04:00 wandklok = 240 echte minuten', async () => {
    await ctx.db.clockIn(ctx.mark.id, '2026-10-24T23:00:00Z');
    const { calc, entry } = await ctx.db.clockOut(ctx.mark.id, '2026-10-25T03:00:00Z');
    assert.equal(calc?.grossMinutes, 240);
    assert.match(entry!.clock_in_at, /T01:00.*\+02:00$/);
    assert.match(entry!.clock_out_at!, /T04:00.*\+01:00$/);
  });

  it('fixIncompleteEntry op de omschakeldag rekent met de juiste offset', async () => {
    const spring = (await ctx.db.clockIn(ctx.mark.id, '2026-03-29T00:30:00+01:00')).entry;
    await ctx.db.sweepStaleEntries('2026-03-30T08:00:00+02:00');
    const fixed = await ctx.db.fixIncompleteEntry(ctx.mark.id, spring.id, '08:00');
    assert.equal(calcShiftMinutes(fixed.clock_in_at, fixed.clock_out_at!).grossMinutes, 390);

    const autumn = (await ctx.db.clockIn(ctx.mark.id, '2026-10-25T00:30:00+02:00')).entry;
    await ctx.db.sweepStaleEntries('2026-10-26T08:00:00+01:00');
    const fixed2 = await ctx.db.fixIncompleteEntry(ctx.mark.id, autumn.id, '08:00');
    assert.equal(calcShiftMinutes(fixed2.clock_in_at, fixed2.clock_out_at!).grossMinutes, 510);
  });

  it('werkweek na omschakeling telt 5 × 8:00 (UTC-invoer)', async () => {
    for (const d of ['26', '27', '28', '29', '30']) {
      await ctx.db.clockIn(ctx.mark.id, `2026-10-${d}T07:00:00Z`);
      await ctx.db.clockOut(ctx.mark.id, `2026-10-${d}T16:00:00Z`);
    }
    const entries = await ctx.db.getEntriesForRange(ctx.mark.id, '2026-10-26', '2026-11-01');
    const week = buildWeekSummary(entries, 2026, 44, weekOpts);
    assert.equal(week.totalNetMinutes, 2400);
    assert.equal(week.rows[0].clockInLabel, '08:00');
  });
});

// ---------------------------------------------------------------------------
describe('4. Vergeten uit te klokken', () => {
  let ctx: Ctx;
  beforeEach(async () => {
    ctx = await setup();
  });
  afterEach(() => teardown(ctx));

  const statusOf = async (id: number) =>
    (await ctx.db.getEntriesForRange(ctx.mark.id, '2026-01-01', '2026-12-31')).find((e) => e.id === id)!.status;

  it('open van gisteren → INCOMPLETE, idempotent', async () => {
    const { entry } = await ctx.db.clockIn(ctx.mark.id, '2026-12-14T16:00:00+01:00');
    assert.equal(await ctx.db.sweepStaleEntries('2026-12-15T00:01:00+01:00'), 1);
    assert.equal(await statusOf(entry.id), 'INCOMPLETE');
    assert.equal(await ctx.db.getOpenEntry(ctx.mark.id), null);
    assert.equal(await ctx.db.sweepStaleEntries('2026-12-15T00:02:00+01:00'), 0);
  });

  it('>14 u open op dezelfde dag → INCOMPLETE; exact 14 u nog niet', async () => {
    const { entry } = await ctx.db.clockIn(ctx.mark.id, '2026-12-14T06:00:00+01:00');
    assert.equal(await ctx.db.sweepStaleEntries('2026-12-14T20:00:00+01:00'), 0);
    assert.equal(await statusOf(entry.id), 'OPEN');
    assert.equal(await ctx.db.sweepStaleEntries('2026-12-14T20:01:00+01:00'), 1);
    assert.equal(await statusOf(entry.id), 'INCOMPLETE');
  });

  it('blokkeert nieuw inklokken niet, telt niet mee, en fix rondt correct af', async () => {
    const old = (await ctx.db.clockIn(ctx.mark.id, '2026-12-14T08:00:00+01:00')).entry;

    const fresh = await ctx.db.clockIn(ctx.mark.id, '2026-12-15T08:00:00+01:00');
    assert.equal(fresh.alreadyOpen, false);
    assert.notEqual(fresh.entry.id, old.id);
    assert.equal(await statusOf(old.id), 'INCOMPLETE');
    await ctx.db.clockOut(ctx.mark.id, '2026-12-15T17:00:00+01:00');

    const summary = async () =>
      buildWeekSummary(await ctx.db.getEntriesForRange(ctx.mark.id, '2026-12-14', '2026-12-20'), 2026, 51, weekOpts);

    let week = await summary();
    assert.equal(week.totalNetMinutes, 480);
    assert.equal(week.workedDays, 1);
    assert.equal(week.incompleteCount, 1);
    assert.equal(week.rows[0].status, 'INCOMPLETE');
    assert.equal(week.rows[0].netMinutes, 0);
    assert.equal((await ctx.db.getIncompleteEntries(ctx.mark.id)).length, 1);

    const fixed = await ctx.db.fixIncompleteEntry(ctx.mark.id, old.id, '16:30');
    assert.equal(fixed.status, 'COMPLETED');
    assert.equal(fixed.break_minutes, 60);
    assert.equal(fixed.note, 'Uitkloktijd aangevuld');
    assert.match(fixed.clock_out_at!, /^2026-12-14T16:30.*\+01:00$/);

    week = await summary();
    assert.equal(week.totalNetMinutes, 480 + 450);
    assert.equal(week.incompleteCount, 0);
    assert.equal((await ctx.db.getIncompleteEntries(ctx.mark.id)).length, 0);
  });

  it('fix weigert ongeldige tijd, tijd vóór inklokken en dienst van een collega', async () => {
    const { entry } = await ctx.db.clockIn(ctx.mark.id, '2026-12-14T08:00:00+01:00');
    await ctx.db.sweepStaleEntries('2026-12-15T08:00:00+01:00');
    await assert.rejects(() => ctx.db.fixIncompleteEntry(ctx.mark.id, entry.id, '5pm'), /tijdformaat/);
    await assert.rejects(() => ctx.db.fixIncompleteEntry(ctx.mark.id, entry.id, '24:00'), /Ongeldige tijd/);
    await assert.rejects(() => ctx.db.fixIncompleteEntry(ctx.mark.id, entry.id, '07:59'), /na de inkloktijd/);
    await assert.rejects(() => ctx.db.fixIncompleteEntry(ctx.andries.id, entry.id, '17:00'), /niet gevonden/);
    assert.equal(await statusOf(entry.id), 'INCOMPLETE');
  });
});

// ---------------------------------------------------------------------------
describe('5. Week- en maandoverzicht', () => {
  let ctx: Ctx;
  beforeEach(async () => {
    ctx = await setup();
  });
  afterEach(() => teardown(ctx));

  it('lege week: precies 5 EMPTY-regels ma–vr, geen weekend', () => {
    const week = buildWeekSummary([], 2026, 51, weekOpts);
    assert.deepEqual(
      week.rows.map((r) => r.dayLabel),
      ['ma', 'di', 'wo', 'do', 'vr']
    );
    assert.ok(week.rows.every((r) => r.status === 'EMPTY' && r.netMinutes === 0 && r.entryId === null));
    assert.equal(week.saldoMinutes, -2400);
    assert.equal(week.overtimeMinutes, 0);
  });

  it('niet-gewerkte dag is leeg; gewerkte zaterdag verschijnt extra; overuren kloppen', async () => {
    for (const d of ['14', '15', '17', '18', '19']) await addDay(ctx.db, ctx.mark.id, `2026-12-${d}`, '07:00', '18:00');
    const week = buildWeekSummary(
      await ctx.db.getEntriesForRange(ctx.mark.id, '2026-12-14', '2026-12-20'),
      2026,
      51,
      weekOpts
    );
    assert.deepEqual(
      week.rows.map((r) => r.dayLabel),
      ['ma', 'di', 'wo', 'do', 'vr', 'za']
    );
    assert.equal(week.rows[2].status, 'EMPTY');
    assert.equal(week.totalNetMinutes, 3000);
    assert.equal(week.overtimeMinutes, 600);
    assert.equal(week.saldoMinutes, 600);
  });

  it('maand: werkdagen als lege regels; kalendermaand-uren los van afgesloten ISO-weken', async () => {
    await addDay(ctx.db, ctx.mark.id, '2026-11-30', '08:00', '17:00');
    for (const d of ['01', '02', '03', '04']) await addDay(ctx.db, ctx.mark.id, `2026-12-${d}`, '08:00', '17:00');
    await addDay(ctx.db, ctx.mark.id, '2026-12-28', '08:00', '17:00');

    const { scheduler } = await scheduling(ctx);
    const { reports, monthKey, monthLabel } = await scheduler.buildMonthReportData(2026, 12);
    const month = reports.find((r) => r.employee.id === ctx.mark.id)!.summary;

    assert.equal(monthKey, '2026-12');
    assert.equal(monthLabel, 'december 2026');
    assert.equal(month.rows.length, 23);
    assert.equal(month.rows.filter((r) => r.status === 'EMPTY').length, 18);
    assert.ok(month.rows.every((r) => r.workDate.startsWith('2026-12')));

    assert.equal(month.workedDays, 5);
    assert.equal(month.totalNetMinutes, 5 * 480);

    assert.deepEqual(
      month.completedWeeks.map((w) => w.weekKey),
      ['2026-W49', '2026-W50', '2026-W51', '2026-W52']
    );
    assert.equal(month.completedWeeks[0].totalNetMinutes, 5 * 480);
    assert.equal(month.completedWeeks[0].saldoMinutes, 0);
  });

  it('grensweek telt in precies één maand', () => {
    const keys = (y: number, m: number) => buildMonthSummary([], y, m, weekOpts).completedWeeks.map((w) => w.weekKey);
    assert.ok(keys(2027, 1).includes('2026-W53'));
    assert.ok(!keys(2026, 12).includes('2026-W53'));
  });

  it('tweede dienst open haalt afgeronde ochtenduren niet uit het weektotaal', async () => {
    await addDay(ctx.db, ctx.mark.id, '2026-12-14', '08:00', '12:00');
    await ctx.db.clockIn(ctx.mark.id, '2026-12-14T13:00:00+01:00');
    const week = buildWeekSummary(await ctx.db.getEntriesForDate(ctx.mark.id, '2026-12-14'), 2026, 51, weekOpts);
    assert.equal(week.totalNetMinutes, 240);
  });

  it('fixIncompleteEntry weigert een al afgeronde dienst te overschrijven', async () => {
    const done = await addDay(ctx.db, ctx.mark.id, '2026-12-14', '08:00', '12:00');
    await assert.rejects(() => ctx.db.fixIncompleteEntry(ctx.mark.id, done.id, '23:00'));
  });

  it('clock-out op een dienst van gisteren boekt geen 25 uur', async () => {
    await ctx.db.clockIn(ctx.mark.id, '2026-12-14T08:00:00+01:00');
    const { entry } = await ctx.db.clockOut(ctx.mark.id, '2026-12-15T09:00:00+01:00');
    assert.equal(entry, null);
  });
});

// ---------------------------------------------------------------------------
describe('6. Express API: scheiding Mark / Andries', () => {
  let ctx: Ctx;
  let server: Server;
  let base: string;

  before(async () => {
    ctx = await setup();
    const { push, mailer, scheduler } = await scheduling(ctx);
    const app = createApp({ config: ctx.config, db: ctx.db, push, mailer, scheduler, adminToken: ctx.adminToken });
    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => resolve());
    });
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  after(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    teardown(ctx);
  });

  const post = (url: string, body?: unknown) =>
    fetch(base + url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body ?? {}),
    });
  const state = async (token: string): Promise<any> => (await fetch(`${base}/api/u/${token}/state`)).json();

  it('klokken met Marks token wijzigt niets bij Andries', async () => {
    assert.equal((await post(`/api/u/${ctx.mark.token}/clock-in`)).status, 200);
    assert.equal((await state(ctx.mark.token)).status, 'CLOCKED_IN');

    const andries = await state(ctx.andries.token);
    assert.equal(andries.employee.name, 'Andries');
    assert.equal(andries.status, 'NOT_CLOCKED_IN');
    assert.equal(andries.openEntry, null);
    assert.equal((await ctx.db.getEntriesForRange(ctx.andries.id, '2000-01-01', '2999-12-31')).length, 0);
    assert.equal((await post(`/api/u/${ctx.andries.token}/clock-out`)).status, 400);
    assert.equal((await state(ctx.mark.token)).status, 'CLOCKED_IN');

    assert.equal((await post(`/api/u/${ctx.mark.token}/clock-out`)).status, 200);
    assert.equal((await state(ctx.mark.token)).status, 'CLOCKED_OUT');
  });

  it('onvolledige dienst: collega kan hem niet fixen, eigenaar wel', async () => {
    const yesterday = nowInTz(TZ).minus({ days: 1 }).set({ hour: 8, minute: 0, second: 0 }).toISO()!;
    const { entry } = await ctx.db.clockIn(ctx.andries.id, yesterday);
    assert.equal((await state(ctx.andries.token)).incompleteEntries.length, 1);
    assert.equal((await state(ctx.mark.token)).incompleteEntries.length, 0);

    const denied = await post(`/api/u/${ctx.mark.token}/fix-incomplete`, { entryId: entry.id, clockOutHHMM: '17:00' });
    assert.equal(denied.status, 400);
    const ok = await post(`/api/u/${ctx.andries.token}/fix-incomplete`, { entryId: entry.id, clockOutHHMM: '17:00' });
    assert.equal(ok.status, 200);
    assert.equal((await state(ctx.andries.token)).incompleteEntries.length, 0);
  });

  it('manifest heeft per medewerker een eigen start_url', async () => {
    for (const emp of [ctx.mark, ctx.andries]) {
      const res = await fetch(`${base}/u/${emp.token}/manifest.webmanifest`);
      assert.equal(res.status, 200);
      assert.match(res.headers.get('content-type')!, /application\/manifest\+json/);
      const manifest: any = await res.json();
      assert.equal(manifest.start_url, `/u/${emp.token}`);
      assert.equal(manifest.short_name, `Klok ${emp.name}`);
    }
    assert.notEqual(ctx.mark.token, ctx.andries.token);
  });

  it('install-windows.cmd bevat alleen de persoonlijke URL', async () => {
    const res = await fetch(`${base}/u/${ctx.mark.token}/install-windows.cmd`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-disposition')!, /Wiscomex-Klok-Mark\.cmd/);
    const cmd = await res.text();
    assert.ok(cmd.includes(`set "APP_URL=${base}/u/${ctx.mark.token}"`));
    assert.ok(!cmd.includes(ctx.andries.token));
    assert.ok(cmd.includes('\r\n'));
  });

  it('onbekend token, fout admintoken en ongeldige maand → 404/400', async () => {
    for (const url of [
      '/u/onbekend',
      '/u/onbekend/manifest.webmanifest',
      '/u/onbekend/install-windows.cmd',
      '/api/u/onbekend/state',
      '/admin/fout',
      '/api/admin/fout/overview',
    ]) {
      assert.equal((await fetch(base + url)).status, 404, url);
    }
    assert.equal((await post('/api/u/onbekend/clock-in')).status, 404);
    assert.equal((await fetch(`${base}/api/admin/${ctx.adminToken}/report/month/2026-13.pdf`)).status, 400);
  });

  it('admin: overzicht toont beide medewerkers, maand-PDF is een PDF, cron tick werkt', async () => {
    const overview: any = await (await fetch(`${base}/api/admin/${ctx.adminToken}/overview`)).json();
    assert.deepEqual(
      overview.employees.map((e: any) => e.name),
      ['Mark', 'Andries']
    );
    assert.equal(overview.settings.autoEmailEnabled, false);

    const pdf = await fetch(`${base}/api/admin/${ctx.adminToken}/report/month/2026-12.pdf`);
    assert.equal(pdf.status, 200);
    assert.equal(Buffer.from(await pdf.arrayBuffer()).subarray(0, 5).toString(), '%PDF-');

    const tick = await fetch(`${base}/api/cron/tick`);
    assert.equal(tick.status, 200);
    assert.equal((await tick.json() as any).ok, true);
  });
});

// ---------------------------------------------------------------------------
describe('7. Scheduler: herinneringen en maandrapport', () => {
  let ctx: Ctx;
  beforeEach(async () => {
    ctx = await setup();
  });
  afterEach(() => teardown(ctx));

  const monday = '2026-12-14';
  const at = (time: string, date = monday) => `${date}T${time}:00+01:00`;

  it('08:05: alleen niet-ingeklokte medewerker krijgt melding, maximaal 1×', async () => {
    const { scheduler, push } = await scheduling(ctx);
    await ctx.db.clockIn(ctx.mark.id, at('07:55'));

    assert.equal((await scheduler.tick(at('08:04'))).remindersSent, 0);
    assert.equal((await scheduler.tick(at('08:05'))).remindersSent, 1);
    assert.equal((await scheduler.tick(at('08:06'))).remindersSent, 0);
    assert.equal((await scheduler.tick(at('09:00'))).remindersSent, 0);

    assert.deepEqual(push.calls, [{ userId: ctx.andries.id, url: `/u/${ctx.andries.token}` }]);
    assert.equal(await ctx.db.hasNotificationSent(ctx.mark.id, monday, 'CLOCK_IN'), false);
  });

  it('dedup overleeft een herstart; volgende werkdag weer een melding', async () => {
    await (await scheduling(ctx)).scheduler.tick(at('08:05'));
    const second = await scheduling(ctx);
    assert.equal((await second.scheduler.tick(at('08:10'))).remindersSent, 0);
    assert.equal((await second.scheduler.tick(at('08:05', '2026-12-15'))).remindersSent, 2);
  });

  it('niet in het weekend en niet na 11:00', async () => {
    const { scheduler, push } = await scheduling(ctx);
    await scheduler.tick(at('08:05', '2026-12-19'));
    await scheduler.tick(at('08:05', '2026-12-20'));
    await scheduler.tick(at('11:01'));
    assert.equal(push.calls.length, 0);
  });

  it('mislukte push wordt niet als verzonden gelogd en later opnieuw geprobeerd', async () => {
    const { scheduler, push } = await scheduling(ctx);
    push.result = { sent: 0, failed: 1 };
    assert.equal((await scheduler.tick(at('08:05'))).remindersSent, 0);
    push.result = { sent: 1, failed: 0 };
    assert.equal((await scheduler.tick(at('08:06'))).remindersSent, 2);
  });

  it('maandrapport 2× aanroepen → exact 1× verstuurd', async () => {
    const { scheduler, mailer } = await scheduling(ctx);
    assert.equal(await scheduler.sendMonthReport(2026, 12), true);
    assert.equal(await scheduler.sendMonthReport(2026, 12), false);
    assert.equal(mailer.calls.length, 1);
    assert.equal(mailer.calls[0].attachmentFilename, 'wiscomex-uren-2026-12.pdf');
    assert.equal((await ctx.db.getReportRun('MONTH', '2026-12'))?.attempts, 1);
  });

  it('automatisch: pas op 1 januari vanaf 07:00, daarna nooit dubbel', async () => {
    await ctx.db.setSetting('auto_email_enabled', 'true');
    const { scheduler, mailer } = await scheduling(ctx);
    assert.equal((await scheduler.tick(at('06:59', '2027-01-01'))).reportsSent, 0);
    assert.equal((await scheduler.tick(at('07:00', '2027-01-01'))).reportsSent, 1);
    assert.equal((await scheduler.tick(at('07:01', '2027-01-01'))).reportsSent, 0);
    assert.equal((await scheduler.tick(at('07:00', '2027-01-02'))).reportsSent, 0);
    assert.equal(mailer.calls.length, 1);
  });

  it('kill-switch uit → geen automatische mail', async () => {
    const { scheduler, mailer } = await scheduling(ctx);
    await scheduler.tick(at('08:00', '2027-01-01'));
    assert.equal(mailer.calls.length, 0);
  });

  it('mislukte verzending: maximaal 3 pogingen', async () => {
    await ctx.db.setSetting('auto_email_enabled', 'true');
    const { scheduler, mailer } = await scheduling(ctx);
    mailer.fail = true;
    for (const m of ['00', '01', '02', '03', '04']) await scheduler.tick(at(`07:${m}`, '2027-01-01'));
    assert.equal(mailer.calls.length, 3);
    const run = (await ctx.db.getReportRun('MONTH', '2026-12'))!;
    assert.equal(run.status, 'FAILED');
    assert.equal(run.attempts, 3);
    assert.equal(run.last_error, 'SMTP down');
  });

  it('echte MailerService zonder SMTP: exact één tekstbestand en PDF in de outbox', async () => {
    const push = new FakePush(ctx.db, ctx.config);
    await push.init();
    const scheduler = new SchedulerService(ctx.db, ctx.config, push, new MailerService(ctx.config));
    await scheduler.sendMonthReport(2026, 12);
    await scheduler.sendMonthReport(2026, 12);
    const files = fs.readdirSync(ctx.config.outboxDir).sort();
    assert.equal(files.filter((f) => f.endsWith('.txt')).length, 1);
    assert.equal(files.filter((f) => f.endsWith('.pdf')).length, 1);
  });

  it('overlappende maandrapport-aanroepen versturen niet dubbel', async () => {
    const { scheduler, mailer } = await scheduling(ctx);
    mailer.delayMs = 50;
    await Promise.all([scheduler.sendMonthReport(2026, 12), scheduler.sendMonthReport(2026, 12)]);
    assert.equal(mailer.calls.length, 1);
  });

  it('overlappende ticks pushen niet dubbel', async () => {
    const { scheduler, push } = await scheduling(ctx);
    push.delayMs = 50;
    await Promise.all([scheduler.tick(at('08:05')), scheduler.tick(at('08:05'))]);
    assert.equal(push.calls.length, 2);
  });
});
