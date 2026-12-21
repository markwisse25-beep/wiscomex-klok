import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { AppConfig } from './config.js';

export interface MailPayload {
  to: string;
  subject: string;
  text: string;
  attachmentFilename?: string;
  attachmentBuffer?: Buffer;
  idempotencyKey?: string;
}

export interface MailResult {
  mode: 'resend' | 'outbox';
  recipient: string;
  isDryRun: boolean;
  pdfSha256: string | null;
  outboxPath?: string;
}

export class MailerService {
  private readonly config: AppConfig;

  constructor(config: AppConfig) {
    this.config = config;
  }

  public isLiveMailConfigured(): boolean {
    return Boolean(this.config.resendApiKey && this.config.mailFrom);
  }

  public async send(payload: MailPayload): Promise<MailResult> {
    const pdfSha256 = payload.attachmentBuffer
      ? crypto.createHash('sha256').update(payload.attachmentBuffer).digest('hex')
      : null;

    const isDryRun = Boolean(this.config.dryRunRecipient);
    const effectiveRecipient = this.config.dryRunRecipient || payload.to;

    if (!this.isLiveMailConfigured() || !effectiveRecipient) {
      fs.mkdirSync(this.config.outboxDir, { recursive: true });
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const baseName = `${stamp}-${payload.subject.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40)}`;
      const txtPath = path.join(this.config.outboxDir, `${baseName}.txt`);
      fs.writeFileSync(
        txtPath,
        `TO: ${effectiveRecipient || '(geen ontvanger ingesteld)'}\nSUBJECT: ${payload.subject}\n\n${payload.text}\n`,
        'utf8'
      );
      if (payload.attachmentBuffer && payload.attachmentFilename) {
        const pdfPath = path.join(this.config.outboxDir, payload.attachmentFilename);
        fs.writeFileSync(pdfPath, payload.attachmentBuffer);
      }
      return {
        mode: 'outbox',
        recipient: effectiveRecipient || 'outbox-lokaal',
        isDryRun: true,
        pdfSha256,
        outboxPath: txtPath,
      };
    }

    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.config.resendApiKey}`,
      'Content-Type': 'application/json',
    };
    if (payload.idempotencyKey) {
      headers['Idempotency-Key'] = payload.idempotencyKey;
    }

    const body: Record<string, unknown> = {
      from: this.config.mailFrom,
      to: [effectiveRecipient],
      subject: isDryRun ? `[TEST] ${payload.subject}` : payload.subject,
      text: payload.text,
    };

    if (payload.attachmentBuffer && payload.attachmentFilename) {
      body.attachments = [
        {
          filename: payload.attachmentFilename,
          content: payload.attachmentBuffer.toString('base64'),
        },
      ];
    }

    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => `HTTP ${res.status}`);
      throw new Error(`Resend fout (${res.status}): ${errText.slice(0, 200)}`);
    }

    return {
      mode: 'resend',
      recipient: effectiveRecipient,
      isDryRun,
      pdfSha256,
    };
  }
}
