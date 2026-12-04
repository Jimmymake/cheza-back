import {
  DELETE_CODE_MAX_ATTEMPTS,
  DeleteVerificationService,
  maskEmail,
} from './delete-verification.service';
import { AuthUser } from '@/types/auth-user.interface';

const actor: AuthUser = {
  userId: 'user-1',
  sessionId: 'session-1',
  organizationId: 'org-1',
  roles: ['SUPER_ADMIN'],
  permissions: [],
  requestId: 'request-1',
};

const target = {
  id: 'emp-1',
  firstName: 'Jane',
  lastName: 'Doe',
  employeeNumber: 'EMP-0007',
};

function createService() {
  const store = new Map<string, string>();
  const redis = {
    get: jest.fn(async (key: string) => store.get(key) ?? null),
    set: jest.fn(async (key: string, value: string) => {
      store.set(key, value);
    }),
    del: jest.fn(async (...keys: string[]) => {
      keys.forEach((key) => store.delete(key));
    }),
    incr: jest.fn(async (key: string) => {
      const next = Number(store.get(key) ?? 0) + 1;
      store.set(key, String(next));
      return next;
    }),
    expire: jest.fn(async () => undefined),
  };
  const prisma = {
    user: {
      findUniqueOrThrow: jest
        .fn()
        .mockResolvedValue({ email: 'admin@cheza.local', firstName: 'Ada' }),
    },
  };
  const mail = { send: jest.fn().mockResolvedValue(undefined) };
  const service = new DeleteVerificationService(
    prisma as never,
    redis as never,
    mail as never,
  );
  const sentCode = () =>
    /^\d{6}$/m.exec(mail.send.mock.calls.at(-1)![0].body as string)![0];
  return { service, redis, mail, store, sentCode };
}

describe('DeleteVerificationService', () => {
  it('emails a 6-digit code to the acting user and stores only its hash', async () => {
    const { service, mail, store, sentCode } = createService();

    const result = await service.send(target, actor);

    expect(mail.send).toHaveBeenCalledWith(
      expect.objectContaining({ to: 'admin@cheza.local' }),
    );
    expect(result.sentTo).toBe('a***@cheza.local');
    expect(JSON.stringify([...store.values()])).not.toContain(sentCode());
  });

  it('accepts the emailed code', async () => {
    const { service, sentCode } = createService();
    await service.send(target, actor);

    await expect(service.verify('emp-1', sentCode(), actor)).resolves.toBeUndefined();
  });

  it('rejects a wrong code', async () => {
    const { service, sentCode } = createService();
    await service.send(target, actor);
    const wrong = sentCode() === '000000' ? '000001' : '000000';

    await expect(service.verify('emp-1', wrong, actor)).rejects.toMatchObject({
      response: { code: 'DELETE_CODE_INVALID' },
    });
  });

  it('rejects when no code was requested', async () => {
    const { service } = createService();

    await expect(service.verify('emp-1', '123456', actor)).rejects.toMatchObject({
      response: { code: 'DELETE_CODE_EXPIRED' },
    });
  });

  it('does not accept a code issued for another employee or another user', async () => {
    const { service, sentCode } = createService();
    await service.send(target, actor);

    await expect(service.verify('emp-2', sentCode(), actor)).rejects.toMatchObject({
      response: { code: 'DELETE_CODE_EXPIRED' },
    });
    await expect(
      service.verify('emp-1', sentCode(), { ...actor, userId: 'user-2' }),
    ).rejects.toMatchObject({ response: { code: 'DELETE_CODE_EXPIRED' } });
  });

  it('throws the code away after too many wrong guesses', async () => {
    const { service, sentCode } = createService();
    await service.send(target, actor);
    const code = sentCode();
    const wrong = code === '000000' ? '000001' : '000000';

    for (let i = 0; i < DELETE_CODE_MAX_ATTEMPTS; i++) {
      await expect(service.verify('emp-1', wrong, actor)).rejects.toMatchObject({
        response: { code: 'DELETE_CODE_INVALID' },
      });
    }
    await expect(service.verify('emp-1', code, actor)).rejects.toMatchObject({
      response: { code: 'DELETE_CODE_EXPIRED' },
    });
  });

  it('cannot be used twice', async () => {
    const { service, sentCode } = createService();
    await service.send(target, actor);
    await service.verify('emp-1', sentCode(), actor);
    await service.consume('emp-1', actor);

    await expect(service.verify('emp-1', sentCode(), actor)).rejects.toMatchObject({
      response: { code: 'DELETE_CODE_EXPIRED' },
    });
  });

  it('refuses to send another code straight away', async () => {
    const { service, mail } = createService();
    await service.send(target, actor);

    await expect(service.send(target, actor)).rejects.toMatchObject({
      response: { code: 'DELETE_CODE_RECENTLY_SENT' },
    });
    expect(mail.send).toHaveBeenCalledTimes(1);
  });

  it('drops the code when the email fails, so a retry is possible', async () => {
    const { service, mail, store } = createService();
    mail.send.mockRejectedValueOnce(new Error('network down'));

    await expect(service.send(target, actor)).rejects.toMatchObject({
      response: { code: 'DELETE_CODE_NOT_SENT' },
    });
    expect(store.size).toBe(0);
    await expect(service.send(target, actor)).resolves.toBeDefined();
  });

  it('masks the email address', () => {
    expect(maskEmail('jimmy@example.com')).toBe('j***@example.com');
  });
});
