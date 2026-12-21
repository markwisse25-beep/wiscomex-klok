import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import nodemailer from 'nodemailer';
import type { AppConfig } from './config.js';

export interface MailPayload {
  to: string;
  subject: string;
  text: string;
  attachmentFilename?: string;
  attachmentBuffer?: Buffer;
}

export interface MailResult {
  mode: 'smtp' | 'outbox';
  recipient: string;
  pdfSha256: string | null;
  outboxPath?: string;
}

export class MailerService {
  private readonly config: AppConfig;

  constructor(config: AppConfig) {
    this.config = config;
  }

  public async send(payload: MailPayload): Promise<MailResult> {
    const pdfSha256 = payload.attachmentBuffer
      ? crypto.createHash('sha256').update(payload.attachmentBuffer).digest('hex')
      : null;

    const effectiveRecipient = this.config.dryRunRecipient || payload.to;
    const hasSmtp = Boolean(this.config.smtp.host && this.config.smtp.from);

    if (!hasSmtp || !effectiveRecipient) {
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
        pdfSha256,
        outboxPath: txtPath,
      };
    }

    const transporter = nodemailer.createTransport({
      host: this.config.smtp.host,
      port: this.config.smtp.port,
      secure: this.config.smtp.secure,
      auth: this.config.smtp.user
        ? { user: this.config.smtp.user, pass: this.config.smtp.pass }
        : undefined,
    });

    await transporter.sendMail({
      from: this.config.smtp.from,
      to: effectiveRecipient,
      subject: this.config.dryRunRecipient ? `[TEST] ${payload.subject}` : payload.subject,
      text: payload.text,
      attachments:
        payload.attachmentBuffer && payload.attachmentFilename
          ? [{ filename: payload.attachmentFilename, content: payload.attachmentBuffer, contentType: 'application/pdf' }]
          : [],
    });

    return {
      mode: 'smtp',
      recipient: effectiveRecipient,
      pdfSha256,
    };
  }
}
