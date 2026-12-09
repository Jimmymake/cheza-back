import { OfficeAddressService } from './office-address.service';

function createService() {
  const sets = new Map<string, Set<string>>();
  const flags = new Set<string>();
  const client = {
    sadd: jest.fn(async (key: string, value: string) => {
      sets.set(key, (sets.get(key) ?? new Set()).add(value));
    }),
    scard: jest.fn(async (key: string) => sets.get(key)?.size ?? 0),
    smembers: jest.fn(async (key: string) => [...(sets.get(key) ?? [])]),
    srem: jest.fn(async (key: string, value: string) => {
      sets.get(key)?.delete(value);
    }),
    expire: jest.fn().mockResolvedValue(1),
    set: jest.fn(async (key: string) => {
      if (flags.has(key)) return null;
      flags.add(key);
      return 'OK';
    }),
    del: jest.fn(async (...keys: string[]) => {
      for (const key of keys) {
        sets.delete(key);
        flags.delete(key);
      }
    }),
  };
  const mail = {
    isConfigured: jest.fn().mockReturnValue(true),
    send: jest.fn().mockResolvedValue(undefined),
  };
  const prisma = {
    user: {
      findMany: jest
        .fn()
        .mockResolvedValue([{ email: 'boss@example.com', firstName: 'Boss' }]),
    },
  };
  const service = new OfficeAddressService(
    { getClient: () => client } as never,
    prisma as never,
    mail as never,
    { get: () => 'https://app.example.com/' } as never,
  );
  return { service, mail };
}

describe('OfficeAddressService', () => {
  it('emails the Super Admin once when three different people are turned away from one address', async () => {
    const { service, mail } = createService();

    await service.refused('org-1', 'user-a', '197.1.1.1');
    // The same person again is still one person.
    await service.refused('org-1', 'user-a', '197.1.1.1');
    await service.refused('org-1', 'user-b', '197.1.1.1');
    // Someone at home, on another address, does not add to it.
    await service.refused('org-1', 'user-z', '102.9.9.9');
    expect(mail.send).not.toHaveBeenCalled();
    expect(await service.pending('org-1')).toEqual([]);

    await service.refused('org-1', 'user-c', '197.1.1.1');
    await service.refused('org-1', 'user-d', '197.1.1.1');

    expect(mail.send).toHaveBeenCalledTimes(1);
    expect(mail.send.mock.calls[0][0]).toEqual(
      expect.objectContaining({
        to: 'boss@example.com',
        action: {
          label: 'Review and allow',
          url: 'https://app.example.com/attendance?tab=settings&allow=197.1.1.1',
        },
      }),
    );
    expect(await service.pending('org-1')).toEqual([
      { address: '197.1.1.1', people: 4 },
    ]);
  });

  it('stops counting an address once it is allowed or dismissed', async () => {
    const { service } = createService();
    for (const user of ['user-a', 'user-b', 'user-c']) {
      await service.refused('org-1', user, '197.1.1.1');
    }
    await service.clear('org-1', '197.1.1.1');
    expect(await service.pending('org-1')).toEqual([]);
  });
});
