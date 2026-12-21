import fs from 'node:fs';
import path from 'node:path';

function loadDotEnv(): void {
  const envPath = path.resolve(process.cwd(), '.env');
  if (!fs.existsSync(envPath)) return;
  const content = fs.readFileSync(envPath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIdx = line.indexOf('=');
    if (eqIdx === -1) continue;
    const key = line.slice(0, eqIdx).trim();
    let value = line.slice(eqIdx + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (!(key in process.env)) {
      process.env[key] = value;
    }
  }
}

loadDotEnv();

export interface AppConfig {
  port: number;
  publicBaseUrl: string;
  timezone: string;
  dbPath: string;
  tursoUrl: string;
  tursoAuthToken: string;
  outboxDir: string;
  adminToken: string;
  cronSecret: string;
  seedEmployees: Array<{ name: string; email: string }>;
  autoEmailEnabled: boolean;
  weeklyEmailEnabled: boolean;
  rinusEmail: string;
  dryRunRecipient: string;
  adminAlertEmail: string;
  reportsStartDate: string;
  smtp: {
    host: string;
    port: number;
    secure: boolean;
    user: string;
    pass: string;
    from: string;
  };
  vapidSubject: string;
  vapidPublicKey: string;
  vapidPrivateKey: string;
}

function parseBool(v: string | undefined, fallback = false): boolean {
  if (!v) return fallback;
  return ['1', 'true', 'yes', 'on'].includes(v.trim().toLowerCase());
}

function parseSeedEmployees(raw: string | undefined): Array<{ name: string; email: string }> {
  const str = (raw ?? 'Mark:,Andries:').trim();
  if (!str) return [];
  return str
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const [name, email = ''] = part.split(':');
      return { name: name.trim(), email: email.trim() };
    })
    .filter((item) => item.name.length > 0);
}

export function loadConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  const dbPath = path.resolve(process.cwd(), overrides.dbPath ?? process.env.DB_PATH ?? './data/wiscomex-klok.db');
  const outboxDir = path.resolve(path.dirname(dbPath), 'outbox');
  const port = overrides.port ?? Number(process.env.PORT ?? '3080');
  const renderExternalUrl = (process.env.RENDER_EXTERNAL_URL ?? '').trim();
  const baseUrl = (
    overrides.publicBaseUrl ??
    (process.env.PUBLIC_BASE_URL || renderExternalUrl || `http://localhost:${port}`)
  ).replace(/\/+$/, '');

  return {
    port,
    publicBaseUrl: baseUrl,
    timezone: overrides.timezone ?? process.env.TIMEZONE ?? 'Europe/Amsterdam',
    dbPath,
    tursoUrl: overrides.tursoUrl ?? (process.env.TURSO_DATABASE_URL ?? '').trim(),
    tursoAuthToken: overrides.tursoAuthToken ?? (process.env.TURSO_AUTH_TOKEN ?? '').trim(),
    outboxDir: overrides.outboxDir ?? outboxDir,
    adminToken: overrides.adminToken ?? process.env.ADMIN_TOKEN ?? '',
    cronSecret: overrides.cronSecret ?? (process.env.CRON_SECRET ?? '').trim(),
    seedEmployees: overrides.seedEmployees ?? parseSeedEmployees(process.env.SEED_EMPLOYEES),
    autoEmailEnabled: overrides.autoEmailEnabled ?? parseBool(process.env.AUTO_EMAIL_ENABLED, false),
    weeklyEmailEnabled: overrides.weeklyEmailEnabled ?? parseBool(process.env.WEEKLY_EMAIL_ENABLED, false),
    rinusEmail: overrides.rinusEmail ?? (process.env.RINUS_EMAIL ?? '').trim(),
    dryRunRecipient: overrides.dryRunRecipient ?? (process.env.DRY_RUN_RECIPIENT ?? '').trim(),
    adminAlertEmail: overrides.adminAlertEmail ?? (process.env.ADMIN_ALERT_EMAIL ?? '').trim(),
    reportsStartDate: overrides.reportsStartDate ?? (process.env.REPORTS_START_DATE ?? '2026-12-01').trim(),
    smtp: overrides.smtp ?? {
      host: (process.env.SMTP_HOST ?? '').trim(),
      port: Number(process.env.SMTP_PORT ?? '587'),
      secure: parseBool(process.env.SMTP_SECURE, false),
      user: (process.env.SMTP_USER ?? '').trim(),
      pass: (process.env.SMTP_PASS ?? '').trim(),
      from: (process.env.SMTP_FROM ?? 'klok@wiscomex.nl').trim(),
    },
    vapidSubject: overrides.vapidSubject ?? (process.env.VAPID_SUBJECT ?? 'mailto:klok@wiscomex.nl').trim(),
    vapidPublicKey: overrides.vapidPublicKey ?? (process.env.VAPID_PUBLIC_KEY ?? '').trim(),
    vapidPrivateKey: overrides.vapidPrivateKey ?? (process.env.VAPID_PRIVATE_KEY ?? '').trim(),
  };
}
