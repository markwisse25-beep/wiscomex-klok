import { loadConfig } from './config.js';
import { KlokDb } from './db.js';
import { MailerService } from './mailer.js';
import { PushService } from './push.js';
import { SchedulerService } from './scheduler.js';
import { createApp } from './server.js';

async function main(): Promise<void> {
  const config = loadConfig();
  const db = new KlokDb(
    {
      dbPath: config.dbPath,
      tursoUrl: config.tursoUrl,
      tursoAuthToken: config.tursoAuthToken,
      requireRemoteDb: config.requireRemoteDb,
    },
    config.timezone
  );
  const { adminToken } = await db.initDefaults(config);
  const push = new PushService(db, config);
  await push.init();
  const mailer = new MailerService(config);
  const scheduler = new SchedulerService(db, config, push, mailer);
  const app = createApp({
    config,
    db,
    push,
    scheduler,
    adminToken,
    liveMailConfigured: mailer.isLiveMailConfigured(),
  });

  scheduler.start();

  app.listen(config.port, '0.0.0.0', () => {
    console.log(`Wiscomex Klok draait op ${config.publicBaseUrl} (poort ${config.port})`);
    console.log('Gebruik "npm run print-links" om de beheer- en medewerkerslinks te tonen.');
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
