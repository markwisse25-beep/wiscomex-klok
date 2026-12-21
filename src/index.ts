import { loadConfig } from './config.js';
import { KlokDb } from './db.js';
import { MailerService } from './mailer.js';
import { PushService } from './push.js';
import { SchedulerService } from './scheduler.js';
import { createApp } from './server.js';

const config = loadConfig();
const db = new KlokDb(config.dbPath, config.timezone);
const { adminToken } = db.initDefaults(config);
const push = new PushService(db, config);
const mailer = new MailerService(config);
const scheduler = new SchedulerService(db, config, push, mailer);
const app = createApp({ config, db, push, mailer, scheduler, adminToken });

scheduler.start();

app.listen(config.port, '0.0.0.0', () => {
  console.log(`Wiscomex Klok draait op ${config.publicBaseUrl} (poort ${config.port})`);
  console.log('Gebruik "npm run print-links" om de beheer- en medewerkerslinks te tonen.');
});
