import { loadConfig } from '../config.js';
import { KlokDb } from '../db.js';

async function main(): Promise<void> {
  const config = loadConfig();
  const db = new KlokDb(
    { dbPath: config.dbPath, tursoUrl: config.tursoUrl, tursoAuthToken: config.tursoAuthToken },
    config.timezone
  );
  const { adminToken } = await db.initDefaults(config);

  console.log(`Beheerpagina: ${config.publicBaseUrl}/admin/${adminToken}`);
  console.log('Persoonlijke inkloklinks:');
  for (const emp of await db.listEmployees(true)) {
    console.log(`  - ${emp.name}: ${config.publicBaseUrl}/u/${emp.token}`);
  }
  db.close();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
