import webpush from 'web-push';
import type { AppConfig } from './config.js';
import type { KlokDb, PushSubRecord } from './db.js';

const ALLOWED_PUSH_HOST_PATTERNS = [
  /^fcm\.googleapis\.com$/i,
  /^android\.googleapis\.com$/i,
  /^updates\.push\.services\.mozilla\.com$/i,
  /^([a-z0-9-]+\.)*push\.apple\.com$/i,
  /^([a-z0-9-]+\.)*notify\.windows\.com$/i,
];

export function isValidPushEndpoint(rawEndpoint: string): boolean {
  try {
    const parsed = new URL(rawEndpoint);
    if (parsed.protocol !== 'https:') return false;
    return ALLOWED_PUSH_HOST_PATTERNS.some((re) => re.test(parsed.hostname));
  } catch {
    return false;
  }
}

export class PushService {
  public publicKey = '';
  private privateKey = '';
  private readonly db: KlokDb;
  private readonly config: AppConfig;

  constructor(db: KlokDb, config: AppConfig) {
    this.db = db;
    this.config = config;
  }

  public async init(): Promise<void> {
    let pub = this.config.vapidPublicKey || (await this.db.getSetting('vapid_public_key')) || '';
    let priv = this.config.vapidPrivateKey || (await this.db.getSetting('vapid_private_key')) || '';

    if (!pub || !priv) {
      const generated = webpush.generateVAPIDKeys();
      pub = generated.publicKey;
      priv = generated.privateKey;
      await this.db.setSetting('vapid_public_key', pub);
      await this.db.setSetting('vapid_private_key', priv);
    }

    this.publicKey = pub;
    this.privateKey = priv;
    webpush.setVapidDetails(this.config.vapidSubject, this.publicKey, this.privateKey);
  }

  public async sendToEmployee(
    userId: number,
    payload: { title: string; body: string; url: string },
    options: { ttlSeconds?: number } = {}
  ): Promise<{ sent: number; failed: number }> {
    const subs = await this.db.listPushSubscriptions(userId);
    let sent = 0;
    let failed = 0;

    for (const sub of subs) {
      const ok = await this.sendOne(sub, payload, options.ttlSeconds);
      if (ok) sent += 1;
      else failed += 1;
    }

    return { sent, failed };
  }

  private async sendOne(
    sub: PushSubRecord,
    payload: { title: string; body: string; url: string },
    ttlSeconds?: number
  ): Promise<boolean> {
    if (!isValidPushEndpoint(sub.endpoint)) {
      await this.db.deletePushSubscription(sub.endpoint);
      return false;
    }
    try {
      await webpush.sendNotification(
        {
          endpoint: sub.endpoint,
          keys: { p256dh: sub.p256dh, auth: sub.auth },
        },
        JSON.stringify(payload),
        ttlSeconds !== undefined ? { TTL: Math.max(60, Math.round(ttlSeconds)) } : undefined
      );
      return true;
    } catch (err: unknown) {
      const statusCode = (err as { statusCode?: number })?.statusCode;
      if (statusCode === 404 || statusCode === 410) {
        await this.db.deletePushSubscription(sub.endpoint);
      }
      return false;
    }
  }
}
