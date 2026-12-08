import {
  Injectable,
  InternalServerErrorException,
  Logger,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { renderEmail } from './email-template';

export interface SendEmailInput {
  to: string;
  subject: string;
  /** Plain words; a blank line starts a new paragraph. */
  body: string;
  /** Title on the email card. The subject is used when left out. */
  heading?: string;
  /** A link that appears on its own line in the body: shown as a button. */
  action?: { label: string; url: string };
  /** A one-time code that appears on its own line in the body: shown large. */
  code?: string;
}

interface NumberFeverPayload {
  apiKey: string;
  email: string;
  title: string;
  body: string;
}

@Injectable()
export class MailService {
  private readonly logger = new Logger(MailService.name);
  private readonly apiUrl: string;
  private readonly apiKey?: string;
  private readonly timeoutMs: number;
  private readonly format: 'html' | 'text';
  private readonly logoUrl?: string;

  constructor(configService: ConfigService) {
    this.apiUrl =
      configService.get<string>('mail.apiUrl') ??
      'https://email.numberfever.com/send-email';
    this.apiKey = configService.get<string>('mail.apiKey');
    this.timeoutMs = configService.get<number>('mail.timeoutMs') ?? 10_000;
    this.format =
      configService.get<string>('mail.format') === 'text' ? 'text' : 'html';
    this.logoUrl = configService.get<string>('mail.logoUrl') || undefined;
  }

  isConfigured(): boolean {
    return Boolean(this.apiKey);
  }

  async send(input: SendEmailInput): Promise<void> {
    if (!this.apiKey) {
      throw new InternalServerErrorException('Email API key is not configured');
    }

    const payload: NumberFeverPayload = {
      apiKey: this.apiKey,
      email: input.to,
      title: input.subject,
      body:
        this.format === 'text'
          ? input.body
          : renderEmail({
              heading: input.heading ?? input.subject,
              body: input.body,
              action: input.action,
              code: input.code,
              logoUrl: this.logoUrl,
            }),
    };

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      const response = await fetch(this.apiUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      // Drain the body so the connection can be reused; never log or return it.
      await response.text();

      if (!response.ok) {
        this.logger.error(
          `Email provider rejected the request (status ${response.status})`,
        );
        throw new InternalServerErrorException(
          'Email provider rejected the request',
        );
      }

      this.logger.log('Email sent successfully');
    } catch (error) {
      if (error instanceof InternalServerErrorException) {
        throw error;
      }
      const message = error instanceof Error ? error.message : 'unknown error';
      this.logger.error(`Failed to send email: ${message}`);
      throw new InternalServerErrorException('Failed to send email');
    } finally {
      clearTimeout(timer);
    }
  }
}
