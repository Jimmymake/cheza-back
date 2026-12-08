import { ConfigService } from '@nestjs/config';
import { InternalServerErrorException } from '@nestjs/common';
import { MailService } from './mail.service';

describe('MailService', () => {
  const originalFetch = global.fetch;

  function createService(values: Record<string, unknown> = {}): MailService {
    return new MailService(
      new ConfigService({
        mail: {
          apiUrl: 'https://email.numberfever.com/send-email',
          apiKey: 'test-api-key',
          timeoutMs: 1_000,
          format: 'text',
          ...values,
        },
      }),
    );
  }

  beforeEach(() => {
    global.fetch = jest.fn();
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('posts the NumberFever payload with the API key from config', async () => {
    (global.fetch as jest.Mock).mockResolvedValue({
      ok: true,
      status: 200,
      text: jest.fn().mockResolvedValue(''),
    });
    const service = createService();

    await service.send({
      to: 'user@example.com',
      subject: 'Hello',
      body: 'Test email.',
    });

    expect(global.fetch).toHaveBeenCalledWith(
      'https://email.numberfever.com/send-email',
      expect.objectContaining({
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    const init = (global.fetch as jest.Mock).mock.calls[0][1];
    expect(JSON.parse(init.body)).toEqual({
      apiKey: 'test-api-key',
      email: 'user@example.com',
      title: 'Hello',
      body: 'Test email.',
    });
  });

  it('refuses to send when no API key is configured', async () => {
    const service = createService({ apiKey: '' });

    await expect(
      service.send({ to: 'user@example.com', subject: 'Hi', body: 'Test' }),
    ).rejects.toThrow(InternalServerErrorException);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('throws without exposing the provider response when it rejects the request', async () => {
    (global.fetch as jest.Mock).mockResolvedValue({
      ok: false,
      status: 401,
      text: jest.fn().mockResolvedValue('secret provider details'),
    });
    const service = createService();

    await expect(
      service.send({ to: 'user@example.com', subject: 'Hi', body: 'Test' }),
    ).rejects.toThrow('Email provider rejected the request');
  });

  it('wraps transport errors and reports whether mail is configured', async () => {
    (global.fetch as jest.Mock).mockRejectedValue(new Error('network down'));
    const service = createService();

    expect(service.isConfigured()).toBe(true);
    expect(createService({ apiKey: '' }).isConfigured()).toBe(false);
    await expect(
      service.send({ to: 'user@example.com', subject: 'Hi', body: 'Test' }),
    ).rejects.toThrow('Failed to send email');
  });
});
