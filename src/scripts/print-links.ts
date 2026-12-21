import { loadConfig } from '../config.js';
import { KlokDb } from '../db.js';

const config = loadConfig();
const db = new KlokDb(config.dbPath, config.timezone);
const { adminToken } = db.initDefaults(config);

console.log(`Beheerpagina: ${config.publicBaseUrl}/admin/${adminToken}`);
console.log('Persoonlijke inkloklinks:');
for (const emp of db.listEmployees(true)) {
  console.log(`  - ${emp.name}: ${config.publicBaseUrl}/u/${emp.token}`);
}
db.close();
