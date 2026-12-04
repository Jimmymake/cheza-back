import { ForbiddenException } from '@nestjs/common';
import { AnalyticsService } from './analytics.service';
import type { AuthUser } from '@/types/auth-user.interface';

function createUser(overrides: Partial<AuthUser> = {}): AuthUser {
  return {
    userId: 'user-1',
    sessionId: 'session-1',
    organizationId: 'org-1',
    roles: [],
    permissions: ['analytics:read'],
    requestId: 'request-1',
    ...overrides,
  };
}

describe('AnalyticsService.overview', () => {
  function createService() {
    const prisma = {
      department: { count: jest.fn().mockResolvedValue(4) },
      employee: { count: jest.fn().mockResolvedValue(10) },
      designation: { count: jest.fn().mockResolvedValue(2) },
    };
    const service = new AnalyticsService(
      prisma as never,
      {} as never,
    );
    return { service, prisma };
  }

  it('aggregates real counts for the active organization', async () => {
    const { service, prisma } = createService();

    const result = await service.overview(
      createUser({
        permissions: [
          'analytics:read',
          'employee:read',
          'department:read',
          'designation:read',
          'branch:read',
        ],
      }),
      'month',
      'organization',
    );
    const stats = result.data.stats;

    expect(result.data.organizationId).toBe('org-1');
    expect(stats.departments).toEqual({ value: 4, previous: 4 });
    expect(stats.employees).toEqual({ value: 10, previous: 10 });
    expect(stats.designations).toEqual({ value: 2, previous: 2 });
    expect(stats.branches).toEqual({ value: 0, previous: 0 });
    expect(stats.shifts).toEqual({ value: 0, previous: 0 });
    expect(stats.holidays).toEqual({ value: 0, previous: 0 });
    expect(stats.messages).toEqual({ value: 0, previous: 0 });
    expect(stats.pendingLeaves).toEqual({ value: 0, previous: 0 });
    expect(prisma.department.count).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ organizationId: 'org-1' }) }),
    );
    expect(prisma.employee.count).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ organizationId: 'org-1', deletedAt: null }),
      }),
    );
  });

  it('leaves out directory statistics the user may not see', async () => {
    const { service, prisma } = createService();

    const result = await service.overview(
      createUser({ permissions: ['analytics:read'] }),
      'month',
      'organization',
    );
    const stats = result.data.stats;

    expect(stats).not.toHaveProperty('branches');
    expect(stats).not.toHaveProperty('departments');
    expect(stats).not.toHaveProperty('designations');
    expect(stats).not.toHaveProperty('employees');
    expect(stats.shifts).toEqual({ value: 0, previous: 0 });
    expect(prisma.employee.count).not.toHaveBeenCalled();
    expect(prisma.department.count).not.toHaveBeenCalled();
    expect(prisma.designation.count).not.toHaveBeenCalled();
  });

  it('rejects a global scope without analytics:read:all', async () => {
    const { service } = createService();

    await expect(
      service.overview(createUser(), 'month', 'all'),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('allows a global super admin and drops the organization filter', async () => {
    const { service, prisma } = createService();

    const result = await service.overview(
      createUser({ roles: ['SUPER_ADMIN'] }),
      'year',
      'all',
    );

    expect(result.data.organizationId).toBeNull();
    expect(result.data.period).toBe('year');
    expect(prisma.employee.count).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.not.objectContaining({ organizationId: expect.anything() }) }),
    );
  });
});
