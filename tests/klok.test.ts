import { describe, it, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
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
  calcDayMinutes,
  calcShiftMinutes,
  formatMinutes,
  nowInTz,
} from '../src/time-calc.js';
import { renderAdminHtml, renderClockHtml } from '../src/views.js';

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
    requireRemoteDb: false,
    outboxDir: path.join(dir, 'outbox'),
    adminToken: 'admin-test-hex',
    cronSecret: 'cron-secret-hex',
    seedEmployees: [
      { name: 'Mark', email: '' },
      { name: 'Andries', email: '' },
    ],
    autoEmailEnabled: false,
    rinusEmail: 'rinus@example.invalid',
    dryRunRecipient: '',
    reportsStartDate: '2026-12-01',
    resendApiKey: '',
    mailFrom: 'klok@example.invalid',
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
  public mode: 'resend' | 'outbox' = 'resend';

  public override isLiveMailConfigured(): boolean {
    return this.mode === 'resend';
  }

  public override async send(payload: MailPayload): Promise<MailResult> {
    this.calls.push(payload);
    if (this.delayMs) await new Promise((r) => setTimeout(r, this.delayMs));
    if (this.fail) throw new Error('Resend down');
    return { mode: this.mode, recipient: payload.to, isDryRun: this.mode === 'outbox', pdfSha256: 'test' };
  }
}

async function scheduling(ctx: Ctx, mailerMode: 'resend' | 'outbox' = 'resend') {
  const push = new FakePush(ctx.db, ctx.config);
  await push.init();
  const mailer = new FakeMailer(ctx.config);
  mailer.mode = mailerMode;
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

// ---------------------------------------------------------------------------
describe('1. Dagpauze, misklikken & ongedaan maken', () => {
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
    assert.equal(formatMinutes(calc!.netMinutes), '8:00');
  });

  it('korte dienst 08:00–12:00 → 0 pauze, 240 netto', async () => {
    await ctx.db.clockIn(ctx.mark.id, '2026-12-14T08:00:00+01:00');
    const { calc } = await ctx.db.clockOut(ctx.mark.id, '2026-12-14T12:00:00+01:00');
    assert.deepEqual(calc, { grossMinutes: 240, breakMinutes: 0, netMinutes: 240 });
  });

  it('misklik om 12:00 + opnieuw inklokken 12:01 → tóch 8:00 netto (geen uur cadeau!)', async () => {
    await ctx.db.clockIn(ctx.mark.id, '2026-12-14T08:00:00+01:00');
    await ctx.db.clockOut(ctx.mark.id, '2026-12-14T12:00:00+01:00');
    await ctx.db.clockIn(ctx.mark.id, '2026-12-14T12:01:00+01:00');
    const { calc } = await ctx.db.clockOut(ctx.mark.id, '2026-12-14T17:00:00+01:00');
    assert.deepEqual(calc, { grossMinutes: 539, breakMinutes: 59, netMinutes: 480 });
  });

  it('echte lunchpauze uitgeklokt (08:00–12:00 + 13:00–17:00) → geen dubbele pauze-aftrek', () => {
    const calc = calcDayMinutes([
      { clock_in_at: '2026-12-14T08:00:00+01:00', clock_out_at: '2026-12-14T12:00:00+01:00', break_minutes: 0, break_overridden: 0 },
      { clock_in_at: '2026-12-14T13:00:00+01:00', clock_out_at: '2026-12-14T17:00:00+01:00', break_minutes: 0, break_overridden: 0 },
    ]);
    assert.deepEqual(calc, { grossMinutes: 480, breakMinutes: 0, netMinutes: 480 });
  });

  it('hele werkdag + 2e avondshift (08:00–17:00 + 19:00–21:00) → behoudt 60 min lunchpauze (10:00 netto)', () => {
    const calc = calcDayMinutes([
      { clock_in_at: '2026-12-14T08:00:00+01:00', clock_out_at: '2026-12-14T17:00:00+01:00', break_minutes: 60, break_overridden: 0 },
      { clock_in_at: '2026-12-14T19:00:00+01:00', clock_out_at: '2026-12-14T21:00:00+01:00', break_minutes: 0, break_overridden: 0 },
    ]);
    assert.deepEqual(calc, { grossMinutes: 660, breakMinutes: 60, netMinutes: 600 });
  });

  it('korte ochtendshift + 2e avondshift (08:00–12:00 + 18:00–20:00) → 6:00 netto, geen extra pauze', () => {
    const calc = calcDayMinutes([
      { clock_in_at: '2026-12-14T08:00:00+01:00', clock_out_at: '2026-12-14T12:00:00+01:00', break_minutes: 0, break_overridden: 0 },
      { clock_in_at: '2026-12-14T18:00:00+01:00', clock_out_at: '2026-12-14T20:00:00+01:00', break_minutes: 0, break_overridden: 0 },
    ]);
    assert.deepEqual(calc, { grossMinutes: 360, breakMinutes: 0, netMinutes: 360 });
  });

  it('reopenTodayShift heropent dezelfde dienst na per ongeluk uitklokken', async () => {
    const started = (await ctx.db.clockIn(ctx.mark.id, '2026-12-14T08:00:00+01:00')).entry;
    await ctx.db.clockOut(ctx.mark.id, '2026-12-14T12:00:00+01:00');
    const reopened = await ctx.db.reopenTodayShift(ctx.mark.id, '2026-12-14T12:01:00+01:00');
    assert.equal(reopened?.id, started.id);
    assert.equal(reopened?.status, 'OPEN');
    assert.equal(reopened?.clock_out_at, null);
  });

  it('gelijktijdig dubbel inklokken faalt niet en levert dezelfde open dienst op', async () => {
    const [a, b] = await Promise.all([
      ctx.db.clockIn(ctx.mark.id, '2026-12-14T08:00:00+01:00'),
      ctx.db.clockIn(ctx.mark.id, '2026-12-14T08:00:01+01:00'),
    ]);
    assert.equal(a.entry.id, b.entry.id);
  });
});

// ---------------------------------------------------------------------------
describe('2. Zomer-/wintertijd & vergeten uitklokken', () => {
  let ctx: Ctx;
  beforeEach(async () => {
    ctx = await setup();
  });
  afterEach(() => teardown(ctx));

  it('zomertijd 29 mrt en wintertijd 25 okt rekenen exacte minuten', async () => {
    await ctx.db.clockIn(ctx.mark.id, '2026-03-29T00:00:00Z');
    const spring = await ctx.db.clockOut(ctx.mark.id, '2026-03-29T02:00:00Z');
    assert.equal(spring.calc?.grossMinutes, 120);

    await ctx.db.clockIn(ctx.mark.id, '2026-10-24T23:00:00Z');
    const autumn = await ctx.db.clockOut(ctx.mark.id, '2026-10-25T03:00:00Z');
    assert.equal(autumn.calc?.grossMinutes, 240);
  });

  it('vergeten uit te klokken → 1 SQL sweep → INCOMPLETE, blokkeert vandaag niet, geen 25u bij clockOut', async () => {
    const old = (await ctx.db.clockIn(ctx.mark.id, '2026-12-14T08:00:00+01:00')).entry;
    assert.equal((await ctx.db.clockOut(ctx.mark.id, '2026-12-15T09:00:00+01:00')).entry, null);
    assert.equal((await ctx.db.getIncompleteEntries(ctx.mark.id)).length, 1);

    const fixed = await ctx.db.fixIncompleteEntry(ctx.mark.id, old.id, '17:00');
    assert.equal(fixed.status, 'COMPLETED');
    await assert.rejects(() => ctx.db.fixIncompleteEntry(ctx.mark.id, old.id, '18:00'));
  });

  it('dag handmatig aanpassen & wissen werkt schoon', async () => {
    await ctx.db.saveDayManual(ctx.mark.id, '2026-12-16', '08:15', '17:15');
    const week = buildWeekSummary(await ctx.db.getEntriesForRange(ctx.mark.id, '2026-12-14', '2026-12-20'), 2026, 51);
    assert.equal(week.totalNetMinutes, 480);

    await ctx.db.deleteDayEntries(ctx.mark.id, '2026-12-16');
    const afterDel = buildWeekSummary(await ctx.db.getEntriesForRange(ctx.mark.id, '2026-12-14', '2026-12-20'), 2026, 51);
    assert.equal(afterDel.totalNetMinutes, 0);
    assert.equal(afterDel.rows.filter((r) => r.status === 'EMPTY').length, 5);
  });

  it('clearTestData wist uren en rapporten maar behoudt Mark, Andries en push-koppeling', async () => {
    await addDay(ctx.db, ctx.mark.id, '2026-12-14', '08:00', '17:00');
    await ctx.db.savePushSubscription(ctx.mark.id, {
      endpoint: 'https://fcm.googleapis.com/fcm/send/test123',
      p256dh: 'k1',
      auth: 'a1',
    });
    await ctx.db.clearTestData();
    assert.equal((await ctx.db.getEntriesForRange(ctx.mark.id, '2026-01-01', '2026-12-31')).length, 0);
    assert.equal((await ctx.db.listEmployees(true)).length, 2);
    assert.equal((await ctx.db.listPushSubscriptions(ctx.mark.id)).length, 1);
  });
});

// ---------------------------------------------------------------------------
describe('3. Productie-guards & views JS-syntax', () => {
  it('requireRemoteDb zonder TURSO_DATABASE_URL weigert op te starten', () => {
    assert.throws(
      () => new KlokDb({ dbPath: '/tmp/x.db', tursoUrl: '', requireRemoteDb: true }),
      /TURSO_DATABASE_URL/
    );
  });

  it('ADMIN_TOKEN met "/" wordt geweigerd', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'klok-slash-'));
    const cfg = loadConfig({ dbPath: path.join(dir, 'k.db'), tursoUrl: '', requireRemoteDb: false, adminToken: 'ab/cd' });
    const db = new KlokDb(cfg.dbPath);
    await assert.rejects(() => db.initDefaults(cfg), /mag geen "\/"/);
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('clock en admin HTML bevatten geldige JS (ook met apostrof in naam) en zetten open Uit niet op 17:00', () => {
    const clockHtml = renderClockHtml({ employeeName: "Mark O'Test", token: 'mark-abc' });
    assert.ok(!clockHtml.includes("s.clockOutLabel || '17:00'"));
    assert.ok(!clockHtml.includes("opts.outVal || '17:00'"));
    for (const html of [
      clockHtml,
      renderAdminHtml({ adminToken: 'adm-123', defaultMonth: '2026-12' }),
    ]) {
      const m = html.match(/<script>([\s\S]*?)<\/script>/);
      assert.ok(m);
      new vm.Script(m[1]);
    }
  });
});

// ---------------------------------------------------------------------------
describe('4. Express API: Mark/Andries scheiding, dag-bewerking, mailto & cron-secret', () => {
  let ctx: Ctx;
  let server: Server;
  let base: string;

  before(async () => {
    ctx = await setup();
    const { push, mailer, scheduler } = await scheduling(ctx);
    const app = createApp({
      config: ctx.config,
      db: ctx.db,
      push,
      scheduler,
      adminToken: ctx.adminToken,
      liveMailConfigured: mailer.isLiveMailConfigured(),
    });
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

  it('klokken + ongedaan maken + scheiding Mark/Andries in 1 roundtrip', async () => {
    const r1: any = await (await post(`/api/u/${ctx.mark.token}/clock-in`)).json();
    assert.equal(r1.state.status, 'CLOCKED_IN');

    const andriesState: any = await (await fetch(`${base}/api/u/${ctx.andries.token}/state`)).json();
    assert.equal(andriesState.status, 'NOT_CLOCKED_IN');

    const r2: any = await (await post(`/api/u/${ctx.mark.token}/clock-out`)).json();
    assert.equal(r2.state.status, 'CLOCKED_OUT');

    const r3: any = await (await post(`/api/u/${ctx.mark.token}/reopen`)).json();
    assert.equal(r3.state.status, 'CLOCKED_IN');

    await post(`/api/u/${ctx.mark.token}/clock-out`);
  });

  it('cron/tick vereist CRON_SECRET, admin mailto & PDF werken', async () => {
    assert.equal((await fetch(`${base}/api/cron/tick`)).status, 401);
    const okTick = await fetch(`${base}/api/cron/tick`, { headers: { 'x-cron-secret': 'cron-secret-hex' } });
    assert.equal(okTick.status, 200);

    const mailto: any = await (await fetch(`${base}/api/admin/${ctx.adminToken}/report/month/2026-12/mailto`)).json();
    assert.equal(mailto.ok, true);
    assert.ok(mailto.mailto.startsWith('mailto:'));

    const pdf = await fetch(`${base}/api/admin/${ctx.adminToken}/report/month/2026-12.pdf`);
    assert.equal(pdf.status, 200);
    assert.equal(Buffer.from(await pdf.arrayBuffer()).subarray(0, 5).toString(), '%PDF-');

    assert.equal((await fetch(`${base}/api/admin/${ctx.adminToken}/report/month/2026-13.pdf`)).status, 400);
  });

  it('manifest per persoon en push-endpoint validatie', async () => {
    const m: any = await (await fetch(`${base}/u/${ctx.andries.token}/manifest.webmanifest`)).json();
    assert.equal(m.start_url, `/u/${ctx.andries.token}`);

    const badPush = await post(`/api/u/${ctx.mark.token}/push/subscribe`, {
      endpoint: 'http://evil.local/steal',
      keys: { p256dh: 'a', auth: 'b' },
    });
    assert.equal(badPush.status, 400);
  });

  it('meerdere shifts op 1 dag: los zichtbaar in DayRow.shifts, los bewerkbaar & wisbaar via /shift', async () => {
    const s1Res: any = await (await post(`/api/u/${ctx.andries.token}/shift`, {
      workDate: '2026-12-15',
      clockInHHMM: '08:00',
      clockOutHHMM: '17:00',
      month: '2026-12',
    })).json();
    assert.equal(s1Res.ok, true);
    const id1 = s1Res.entry.id;

    const s2Res: any = await (await post(`/api/u/${ctx.andries.token}/shift`, {
      workDate: '2026-12-15',
      clockInHHMM: '19:00',
      clockOutHHMM: '21:00',
      month: '2026-12',
    })).json();
    assert.equal(s2Res.ok, true);
    const id2 = s2Res.entry.id;

    const row = s2Res.state.month.rows.find((r: any) => r.workDate === '2026-12-15');
    assert.equal(row.shifts.length, 2);
    assert.equal(row.shifts[0].clockInLabel, '08:00');
    assert.equal(row.shifts[0].clockOutLabel, '17:00');
    assert.equal(row.shifts[1].clockInLabel, '19:00');
    assert.equal(row.shifts[1].clockOutLabel, '21:00');
    assert.equal(row.netMinutes, 600); // 10:00 netto (8:00 + 2:00)

    // Edit only shift 2 without wiping shift 1
    const editRes: any = await (await post(`/api/u/${ctx.andries.token}/shift`, {
      entryId: id2,
      workDate: '2026-12-15',
      clockInHHMM: '19:00',
      clockOutHHMM: '21:30',
      month: '2026-12',
    })).json();
    const rowAfterEdit = editRes.state.month.rows.find((r: any) => r.workDate === '2026-12-15');
    assert.equal(rowAfterEdit.shifts.length, 2);
    assert.equal(rowAfterEdit.shifts[0].id, id1);
    assert.equal(rowAfterEdit.shifts[1].clockOutLabel, '21:30');
    assert.equal(rowAfterEdit.netMinutes, 630);

    // Delete only shift 2 -> shift 1 remains intact
    const delRes: any = await (await fetch(`${base}/api/u/${ctx.andries.token}/shift/${id2}?month=2026-12`, {
      method: 'DELETE',
    })).json();
    const rowAfterDel = delRes.state.month.rows.find((r: any) => r.workDate === '2026-12-15');
    assert.equal(rowAfterDel.shifts.length, 1);
    assert.equal(rowAfterDel.shifts[0].id, id1);
    assert.equal(rowAfterDel.netMinutes, 480);
  });
  it('open shift aanpassen zonder uitkloktijd behoudt CLOCKED_IN en werkt clockInLabel bij', async () => {
    await post(`/api/u/${ctx.mark.token}/clock-in`);
    const st: any = await (await fetch(`${base}/api/u/${ctx.mark.token}/state`)).json();
    const openId = st.openEntry.id;
    const todayIso = st.todayIso;

    const editRes: any = await (await post(`/api/u/${ctx.mark.token}/shift`, {
      entryId: openId,
      workDate: todayIso,
      clockInHHMM: '08:15',
      clockOutHHMM: '',
    })).json();
    assert.equal(editRes.ok, true);
    assert.equal(editRes.state.status, 'CLOCKED_IN');
    assert.equal(editRes.state.today.clockInLabel, '08:15');
    assert.equal(editRes.state.openEntry.clock_out_at, null);

    await post(`/api/u/${ctx.mark.token}/clock-out`);
  });

  it('saveShiftManual: optionele uitkloktijd voor open, afgeronde en onvolledige shifts', async () => {
    const today = '2026-12-24';
    const nowAt10 = '2026-12-24T10:00:00+01:00';
    const nowAt0757 = '2026-12-24T07:57:00+01:00';

    // 1. Nieuwe shift vandaag zonder uitkloktijd -> OPEN (ook als starttijd iets na nu ligt)
    const createdOpen = await ctx.db.saveShiftManual({
      userId: ctx.mark.id,
      workDate: today,
      clockInHHMM: '08:00',
      clockOutHHMM: '',
      nowIso: nowAt0757,
    });
    assert.equal(createdOpen.status, 'OPEN');
    assert.equal(createdOpen.clock_out_at, null);

    // 2e open shift vandaag zonder uitkloktijd wordt geweigerd
    await assert.rejects(
      () =>
        ctx.db.saveShiftManual({
          userId: ctx.mark.id,
          workDate: today,
          clockInHHMM: '09:00',
          clockOutHHMM: '',
          nowIso: nowAt10,
        }),
      /lopende shift/
    );

    // 2. Bestaande OPEN shift vandaag aanpassen met lege uitkloktijd -> blijft OPEN
    const updatedOpen = await ctx.db.saveShiftManual({
      userId: ctx.mark.id,
      entryId: createdOpen.id,
      workDate: today,
      clockInHHMM: '08:10',
      clockOutHHMM: '',
      nowIso: nowAt10,
    });
    assert.equal(updatedOpen.status, 'OPEN');
    assert.equal(updatedOpen.clock_out_at, null);
    assert.ok(updatedOpen.clock_in_at.includes('T08:10:00'));

    // 3. Bestaande OPEN shift vandaag aanpassen mét uitkloktijd -> COMPLETED met pauze
    const completedToday = await ctx.db.saveShiftManual({
      userId: ctx.mark.id,
      entryId: createdOpen.id,
      workDate: today,
      clockInHHMM: '08:00',
      clockOutHHMM: '17:00',
      nowIso: nowAt10,
    });
    assert.equal(completedToday.status, 'COMPLETED');
    assert.equal(completedToday.break_minutes, 60);

    // 4. Bestaande COMPLETED shift vandaag leegmaken -> wordt weer OPEN
    const reopened = await ctx.db.saveShiftManual({
      userId: ctx.mark.id,
      entryId: createdOpen.id,
      workDate: today,
      clockInHHMM: '08:05',
      clockOutHHMM: '',
      nowIso: nowAt10,
    });
    assert.equal(reopened.status, 'OPEN');
    assert.equal(reopened.clock_out_at, null);
    assert.equal(reopened.break_minutes, null);

    // 5. Eerdere dag zonder uitkloktijd weigert (nieuwe en COMPLETED)
    await assert.rejects(
      () =>
        ctx.db.saveShiftManual({
          userId: ctx.mark.id,
          workDate: '2026-12-23',
          clockInHHMM: '08:00',
          clockOutHHMM: '',
          nowIso: nowAt10,
        }),
      /uitkloktijd/
    );
    const pastCompleted = await addDay(ctx.db, ctx.mark.id, '2026-12-22', '08:00', '17:00');
    await assert.rejects(
      () =>
        ctx.db.saveShiftManual({
          userId: ctx.mark.id,
          entryId: pastCompleted.id,
          workDate: '2026-12-22',
          clockInHHMM: '08:30',
          clockOutHHMM: '',
          nowIso: nowAt10,
        }),
      /uitkloktijd/
    );

    // 6. INCOMPLETE shift op eerdere dag met lege uitkloktijd -> werkt inkloktijd bij en blijft INCOMPLETE
    const inc = await ctx.db.insertCompletedEntryForTest({
      userId: ctx.mark.id,
      workDate: '2026-12-21',
      clockInIso: '2026-12-21T08:00:00+01:00',
      clockOutIso: '2026-12-21T17:00:00+01:00',
      status: 'INCOMPLETE',
    });
    await ctx.db.client.execute({
      sql: 'UPDATE time_entries SET clock_out_at = NULL, break_minutes = NULL WHERE id = ?',
      args: [inc.id],
    });
    const fixedIncIn = await ctx.db.saveShiftManual({
      userId: ctx.mark.id,
      entryId: inc.id,
      workDate: '2026-12-21',
      clockInHHMM: '08:15',
      clockOutHHMM: '',
      nowIso: nowAt10,
    });
    assert.equal(fixedIncIn.status, 'INCOMPLETE');
    assert.equal(fixedIncIn.clock_out_at, null);
    assert.ok(fixedIncIn.clock_in_at.includes('T08:15:00'));

    // Cleanup open shift from mark
    await ctx.db.deleteShift(ctx.mark.id, createdOpen.id);
  });
});

// ---------------------------------------------------------------------------
describe('5. Scheduler: 08:05 melding, harde noodstop & atomic maandrapport', () => {
  let ctx: Ctx;
  beforeEach(async () => {
    ctx = await setup({ autoEmailEnabled: true });
  });
  afterEach(() => teardown(ctx));

  const at = (time: string, date = '2026-12-14') => `${date}T${time}:00+01:00`;

  it('08:05 melding: alleen niet-ingeklokte medewerker, gededupliceerd ook bij gelijktijdige ticks', async () => {
    const { scheduler, push } = await scheduling(ctx);
    await ctx.db.clockIn(ctx.mark.id, at('07:55'));
    push.delayMs = 30;
    await Promise.all([scheduler.tick(at('08:05')), scheduler.tick(at('08:05'))]);
    assert.deepEqual(push.calls, [{ userId: ctx.andries.id, url: `/u/${ctx.andries.token}` }]);
  });

  it('harde env-noodstop AUTO_EMAIL_ENABLED=false blokkeert zelfs als DB-setting aan staat', async () => {
    teardown(ctx);
    ctx = await setup({ autoEmailEnabled: false });
    await ctx.db.setSetting('auto_email_enabled', 'true');
    const { scheduler, mailer } = await scheduling(ctx, 'resend');
    await scheduler.tick(at('08:00', '2027-01-01'));
    assert.equal(mailer.calls.length, 0);
  });

  it('outbox of onafgeronde maand krijgt NOOIT status SENT en blokkeert echte 1e-van-de-maand mail niet', async () => {
    await ctx.db.setSetting('auto_email_enabled', 'true');
    // Manual send during December (unfinished!) -> status TEST, NOT SENT
    const { scheduler: s1 } = await scheduling(ctx, 'resend');
    await s1.sendMonthReport(2026, 12, { manual: true, now: nowInTz(TZ, at('15:00', '2026-12-21')) });
    assert.equal((await ctx.db.getReportRun('MONTH', '2026-12'))?.status, 'TEST');

    // On Jan 1 07:00, real auto report DOES send and marks SENT!
    const { scheduler: s2, mailer: m2 } = await scheduling(ctx, 'resend');
    const res = await s2.tick(at('07:00', '2027-01-01'));
    assert.equal(res.reportsSent, 1);
    assert.equal((await ctx.db.getReportRun('MONTH', '2026-12'))?.status, 'SENT');
    assert.equal(m2.calls.length, 1);

    // Next tick never duplicates
    assert.equal((await s2.tick(at('07:05', '2027-01-01'))).reportsSent, 0);
  });

  it('twee gelijktijdige instanties (zelfde DB) versturen maandrapport exact 1× via atomic claim', async () => {
    await ctx.db.setSetting('auto_email_enabled', 'true');
    const a = await scheduling(ctx, 'resend');
    const b = await scheduling(ctx, 'resend');
    a.mailer.delayMs = 40;
    b.mailer.delayMs = 40;

    await Promise.all([a.scheduler.tick(at('07:00', '2027-01-01')), b.scheduler.tick(at('07:00', '2027-01-01'))]);
    assert.equal(a.mailer.calls.length + b.mailer.calls.length, 1);
  });
});
