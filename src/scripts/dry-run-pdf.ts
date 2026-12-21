import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from '../config.js';
import { KlokDb } from '../db.js';
import { MailerService } from '../mailer.js';
import { PushService } from '../push.js';
import { SchedulerService } from '../scheduler.js';

async function main(): Promise<void> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wiscomex-klok-dryrun-'));
  const outboxDir = path.resolve(process.cwd(), 'data', 'outbox');
  const config = loadConfig({
    dbPath: path.join(tmpDir, 'dryrun.db'),
    tursoUrl: '',
    tursoAuthToken: '',
    outboxDir,
    autoEmailEnabled: false,
    dryRunRecipient: '',
    smtp: { host: '', port: 587, secure: false, user: '', pass: '', from: 'klok@wiscomex.nl' },
  });

  const db = new KlokDb(config.dbPath, config.timezone);
  await db.initDefaults(config);
  const [mark, andries] = await db.listEmployees(true);

  await db.insertCompletedEntryForTest({
    userId: mark.id,
    workDate: '2026-12-14',
    clockInIso: '2026-12-14T08:00:00+01:00',
    clockOutIso: '2026-12-14T17:00:00+01:00',
  });
  await db.insertCompletedEntryForTest({
    userId: mark.id,
    workDate: '2026-12-15',
    clockInIso: '2026-12-15T07:55:00+01:00',
    clockOutIso: '2026-12-15T17:30:00+01:00',
  });
  await db.insertCompletedEntryForTest({
    userId: mark.id,
    workDate: '2026-12-17',
    clockInIso: '2026-12-17T08:00:00+01:00',
    clockOutIso: '2026-12-17T12:00:00+01:00',
  });

  await db.insertCompletedEntryForTest({
    userId: andries.id,
    workDate: '2026-12-14',
    clockInIso: '2026-12-14T08:00:00+01:00',
    clockOutIso: '2026-12-14T17:00:00+01:00',
  });
  await db.insertCompletedEntryForTest({
    userId: andries.id,
    workDate: '2026-12-15',
    clockInIso: '2026-12-15T08:00:00+01:00',
    clockOutIso: '2026-12-15T17:15:00+01:00',
  });

  const push = new PushService(db, config);
  await push.init();
  const mailer = new MailerService(config);
  const scheduler = new SchedulerService(db, config, push, mailer);

  const ok = await scheduler.sendMonthReport(2026, 12, true);
  db.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });

  if (!ok) {
    throw new Error('Droge PDF-run mislukt');
  }
  const pdfPath = path.join(outboxDir, 'wiscomex-uren-2026-12.pdf');
  const stat = fs.statSync(pdfPath);
  console.log(`Droge PDF-run geslaagd: ${pdfPath} (${stat.size} bytes)`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
