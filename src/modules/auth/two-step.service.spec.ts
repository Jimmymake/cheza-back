import { HttpException } from '@nestjs/common';
import { TwoStepService, maskEmail } from './two-step.service';

const person = {
  userId: 'user-1',
  organizationId: 'org-1',
  email: 'jane@example.com',
  firstName: 'Jane',
};

function createService(options: { mailConfigured?: boolean } = {}) {
  const store = new Map<string, string>();
  const redis = {
    get: jest.fn(async (key: string) => store.get(key) ?? null),
    set: jest.fn(async (key: string, value: string) => {
      store.set(key, value);
    }),
    del: jest.fn(async (key: string) => {
      store.delete(key);
    }),
  };
  const mail = {
    isConfigured: jest.fn().mockReturnValue(options.mailConfigured ?? true),
    send: jest.fn().mockResolvedValue(undefined),
  };
  const rbac = {
    getEffectivePermissions: jest.fn().mockResolvedValue(['auth:two_step']),
  };
  const service = new TwoStepService(
    redis as never,
    mail as never,
    rbac as never,
  );
  /** The code as the person would read it in the latest email. */
  const emailedCode = () => mail.send.mock.calls.at(-1)![0].code as string;
  return { service, store, mail, rbac, emailedCode };
}

describe('two-step sign-in', () => {
  it('asks only people who have the permission', async () => {
    const { service, rbac } = createService();
    expect(await service.required('user-1', 'org-1', ['TELEMARKETER'])).toBe(
      true,
    );
    rbac.getEffectivePermissions.mockResolvedValue(['lead:read']);
    expect(await service.required('user-1', 'org-1', ['TELEMARKETER'])).toBe(
      false,
    );
  });

  it('never asks the Super Admin, and nobody when email is not set up', async () => {
    const { service } = createService();
    expect(await service.required('user-1', 'org-1', ['SUPER_ADMIN'])).toBe(
      false,
    );
    const noMail = createService({ mailConfigured: false });
    expect(
      await noMail.service.required('user-1', 'org-1', ['TELEMARKETER']),
    ).toBe(false);
  });

  it('emails six digits, keeps only a hash, and accepts the code once', async () => {
    const { service, store, mail, emailedCode } = createService();

    const prompt = await service.start(person);
    const code = emailedCode();

    expect(mail.send.mock.calls[0][0].to).toBe('jane@example.com');
    expect(prompt.sentTo).toBe('j•••@example.com');
    expect([...store.values()].join()).not.toContain(code);

    expect(await service.verify(prompt.challengeId, code)).toEqual({
      ok: true,
      userId: 'user-1',
      organizationId: 'org-1',
    });
    expect(await service.verify(prompt.challengeId, code)).toEqual({
      ok: false,
      reason: 'expired',
    });
  });

  it('ends the sign-in after five wrong codes', async () => {
    const { service, emailedCode } = createService();
    const prompt = await service.start(person);
    const code = emailedCode();
    const wrong = code === '000000' ? '000001' : '000000';

    for (let attempt = 1; attempt <= 4; attempt++) {
      expect(await service.verify(prompt.challengeId, wrong)).toMatchObject({
        ok: false,
        reason: 'wrong_code',
      });
    }
    expect(await service.verify(prompt.challengeId, wrong)).toMatchObject({
      ok: false,
      reason: 'too_many_attempts',
    });
    // Even the right code is useless now.
    expect(await service.verify(prompt.challengeId, code)).toMatchObject({
      ok: false,
      reason: 'expired',
    });
  });

  it('stops working after ten minutes', async () => {
    const { service, emailedCode } = createService();
    const prompt = await service.start(person);
    const code = emailedCode();

    jest.useFakeTimers().setSystemTime(Date.now() + 11 * 60 * 1000);
    try {
      expect(await service.verify(prompt.challengeId, code)).toEqual({
        ok: false,
        reason: 'expired',
      });
    } finally {
      jest.useRealTimers();
    }
  });

  it('sends a new code only after a short wait, and the old one stops working', async () => {
    const { service, emailedCode } = createService();
    const prompt = await service.start(person);
    const first = emailedCode();

    await expect(service.resend(prompt.challengeId)).rejects.toBeInstanceOf(
      HttpException,
    );

    jest.useFakeTimers().setSystemTime(Date.now() + 31 * 1000);
    try {
      await service.resend(prompt.challengeId);
      const second = emailedCode();
      if (second !== first) {
        expect(await service.verify(prompt.challengeId, first)).toMatchObject({
          ok: false,
          reason: 'wrong_code',
        });
      }
      expect(await service.verify(prompt.challengeId, second)).toMatchObject({
        ok: true,
      });
    } finally {
      jest.useRealTimers();
    }
  });

  it('fails the sign-in cleanly when the email cannot be sent', async () => {
    const { service, mail, store } = createService();
    mail.send.mockRejectedValue(new Error('provider down'));

    await expect(service.start(person)).rejects.toMatchObject({
      response: { code: 'TWO_STEP_SEND_FAILED' },
    });
    expect(store.size).toBe(0);
  });

  it('hides most of the address', () => {
    expect(maskEmail('jane@example.com')).toBe('j•••@example.com');
  });
});
