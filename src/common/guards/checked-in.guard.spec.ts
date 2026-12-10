import { ForbiddenException } from '@nestjs/common';
import { CheckedInGuard } from './checked-in.guard';

function setup(options: {
  method?: string;
  roles?: string[];
  allowed?: boolean;
  employee?: boolean;
  open?: boolean;
}) {
  const prisma = {
    employee: {
      findFirst: jest
        .fn()
        .mockResolvedValue(options.employee === false ? null : { id: 'e-1' }),
    },
    attendance: {
      findFirst: jest.fn().mockResolvedValue(options.open ? { id: 'a' } : null),
    },
  };
  const reflector = {
    getAllAndOverride: jest.fn((key: string) =>
      key === 'allowBeforeCheckIn' ? Boolean(options.allowed) : false,
    ),
  };
  const guard = new CheckedInGuard(reflector as never, prisma as never);
  const context = {
    getHandler: () => null,
    getClass: () => null,
    switchToHttp: () => ({
      getRequest: () => ({
        method: options.method ?? 'POST',
        user: {
          userId: 'u-1',
          organizationId: 'org-1',
          roles: options.roles ?? ['TELEMARKETER'],
        },
      }),
    }),
  };
  return { run: () => guard.canActivate(context as never), prisma };
}

describe('CheckedInGuard', () => {
  it('stops a telemarketer who has not checked in from changing anything', async () => {
    await expect(setup({}).run()).rejects.toThrow(ForbiddenException);
  });

  it('lets them view', async () => {
    const { run, prisma } = setup({ method: 'GET' });
    await expect(run()).resolves.toBe(true);
    expect(prisma.employee.findFirst).not.toHaveBeenCalled();
  });

  it('lets them work once checked in', async () => {
    await expect(setup({ open: true }).run()).resolves.toBe(true);
  });

  it('lets them sign in and check in', async () => {
    await expect(setup({ allowed: true }).run()).resolves.toBe(true);
  });

  it('does not hold back other roles, a Lead Telemarketer or the Super Admin', async () => {
    for (const roles of [
      ['HR_MANAGER'],
      ['TELEMARKETER', 'TELEMARKETER_LEAD'],
      ['TELEMARKETER', 'SUPER_ADMIN'],
    ]) {
      await expect(setup({ roles }).run()).resolves.toBe(true);
    }
  });

  it('does not lock out someone with no employee record', async () => {
    await expect(setup({ employee: false }).run()).resolves.toBe(true);
  });
});
