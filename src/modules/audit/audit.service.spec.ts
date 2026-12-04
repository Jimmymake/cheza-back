import { AuditService } from './audit.service';
import { AuthUser } from '@/types/auth-user.interface';

function createService() {
  const prisma = {
    auditLog: {
      findMany: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(0),
    },
  };
  const service = new AuditService(
    prisma as never,
    {} as never,
    { get: () => undefined } as never,
  );
  return { service, prisma };
}

function createUser(overrides: Partial<AuthUser>): AuthUser {
  return {
    userId: 'user-1',
    organizationId: 'org-1',
    roles: [],
    permissions: ['audit:read'],
    requestId: 'req-1',
    ...overrides,
  } as AuthUser;
}

async function whereFor(user: AuthUser) {
  const { service, prisma } = createService();
  await service.findAll({}, user);
  return prisma.auditLog.findMany.mock.calls[0][0].where;
}

describe('AuditService.findAll visibility', () => {
  it('shows a person only their own entries when no permission opens an area', async () => {
    const where = await whereFor(createUser({}));

    expect(where.organizationId).toBe('org-1');
    expect(where.OR).toEqual([
      { category: { in: [] } },
      { actorId: 'user-1' },
    ]);
  });

  it('opens the areas a person has permissions for, whatever their role', async () => {
    const where = await whereFor(
      createUser({
        roles: ['FINANCE'],
        permissions: ['audit:read', 'salary:read', 'lead:read:all', 'user:read'],
      }),
    );

    expect(where.OR[0].category.in.sort()).toEqual(
      ['lead', 'permission', 'role', 'salary', 'user'].sort(),
    );
  });

  it("does not open other telemarketers' work with plain lead and call access", async () => {
    const where = await whereFor(
      createUser({
        roles: ['TELEMARKETER'],
        permissions: ['audit:read', 'lead:read', 'call:read', 'call:create', 'campaign:read'],
      }),
    );

    expect(where.OR[0].category.in).toEqual([]);
  });

  it('opens the whole organization with audit:read:all', async () => {
    const where = await whereFor(
      createUser({ permissions: ['audit:read', 'audit:read:all'] }),
    );

    expect(where.organizationId).toBe('org-1');
    expect(where.OR).toBeUndefined();
  });

  it('lets a Super Admin see every organization', async () => {
    const where = await whereFor(createUser({ roles: ['SUPER_ADMIN'] }));

    expect(where.organizationId).toBeUndefined();
    expect(where.OR).toBeUndefined();
  });
});
