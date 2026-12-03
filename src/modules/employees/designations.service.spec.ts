import { ConflictException, NotFoundException } from '@nestjs/common';
import { DesignationsService } from './designations.service';
import type { AuthUser } from '@/types/auth-user.interface';

const user: AuthUser = {
  userId: 'user-1',
  sessionId: 'session-1',
  organizationId: 'org-1',
  roles: [],
  permissions: ['designation:manage'],
  requestId: 'request-1',
};

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: 'des-1',
    organizationId: 'org-1',
    name: 'Team Leader',
    description: null,
    departmentId: null,
    department: null,
    isActive: true,
    createdAt: new Date(),
    updatedAt: new Date(),
    _count: { employees: 0 },
    ...overrides,
  };
}

function createService() {
  const tx = {
    designation: {
      create: jest.fn().mockResolvedValue(row()),
      update: jest.fn().mockResolvedValue(row({ name: 'Supervisor' })),
      delete: jest.fn().mockResolvedValue(row()),
    },
    employee: {
      updateMany: jest.fn().mockResolvedValue({ count: 3 }),
      findMany: jest.fn().mockResolvedValue([]),
    },
    role: { findUnique: jest.fn().mockResolvedValue({ id: 'role-1' }) },
    userRole: {
      findFirst: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockResolvedValue({}),
    },
  };
  const prisma = {
    designation: {
      findMany: jest.fn().mockResolvedValue([row({ _count: { employees: 4 } })]),
      findFirst: jest.fn(),
    },
    department: { findFirst: jest.fn().mockResolvedValue({ id: 'dep-1' }) },
    $transaction: jest.fn((fn: (client: typeof tx) => unknown) =>
      Promise.resolve(fn(tx)),
    ),
  };
  const audit = { log: jest.fn().mockResolvedValue(undefined) };
  const rbac = { invalidate: jest.fn().mockResolvedValue(undefined) };
  const service = new DesignationsService(
    prisma as never,
    audit as never,
    rbac as never,
  );
  return { service, prisma, tx, audit, rbac };
}

describe('DesignationsService', () => {
  it('lists only the active organization, with employee counts', async () => {
    const { service, prisma } = createService();
    const result = await service.list('org-1');

    expect(prisma.designation.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { organizationId: 'org-1' } }),
    );
    expect(result[0]).toMatchObject({ name: 'Team Leader', employeeCount: 4 });
    expect(result[0]).not.toHaveProperty('_count');
  });

  it('creates a designation in the caller organization and audits it', async () => {
    const { service, prisma, tx, audit } = createService();
    prisma.designation.findFirst.mockResolvedValue(null);

    const result = await service.create({ name: 'Team Leader' }, user);

    expect(tx.designation.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          organizationId: 'org-1',
          name: 'Team Leader',
          description: null,
          departmentId: null,
        },
      }),
    );
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'designation.created', organizationId: 'org-1' }),
      tx,
    );
    expect(result.employeeCount).toBe(0);
  });

  it('rejects a name that already exists, ignoring case', async () => {
    const { service, prisma, tx } = createService();
    prisma.designation.findFirst.mockResolvedValue({ id: 'other' });

    await expect(service.create({ name: 'team leader' }, user)).rejects.toThrow(
      ConflictException,
    );
    expect(prisma.designation.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          organizationId: 'org-1',
          name: { equals: 'team leader', mode: 'insensitive' },
        }),
      }),
    );
    expect(tx.designation.create).not.toHaveBeenCalled();
  });

  it('copies a rename to the job title of employees holding it', async () => {
    const { service, prisma, tx } = createService();
    prisma.designation.findFirst
      .mockResolvedValueOnce(row()) // the designation being edited
      .mockResolvedValueOnce(null); // no name clash

    await service.update('des-1', { name: 'Supervisor' }, user);

    expect(tx.employee.updateMany).toHaveBeenCalledWith({
      where: { organizationId: 'org-1', designationId: 'des-1' },
      data: { jobTitle: 'Supervisor' },
    });
  });

  it('moves holders when the designation is given a department', async () => {
    const { service, prisma, tx } = createService();
    prisma.designation.findFirst.mockResolvedValueOnce(row());
    tx.designation.update.mockResolvedValue(row({ departmentId: 'dep-1' }));

    await service.update('des-1', { departmentId: 'dep-1' }, user);

    expect(prisma.department.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'dep-1', organizationId: 'org-1', isActive: true },
      }),
    );
    expect(tx.employee.updateMany).toHaveBeenCalledWith({
      where: { organizationId: 'org-1', designationId: 'des-1' },
      data: { departmentId: 'dep-1' },
    });
  });

  it('gives holders the role of the department they are moved to', async () => {
    const { service, prisma, tx, rbac } = createService();
    prisma.designation.findFirst.mockResolvedValueOnce(row({ name: 'Telemarketer' }));
    tx.designation.update.mockResolvedValue(
      row({ name: 'Telemarketer', departmentId: 'dep-1' }),
    );
    tx.employee.findMany.mockResolvedValue([
      { userId: 'user-7', department: { name: 'Telemarketers' } },
    ]);

    await service.update('des-1', { departmentId: 'dep-1' }, user);

    expect(tx.role.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { name: 'TELEMARKETER' } }),
    );
    expect(tx.userRole.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        organizationId: 'org-1',
        userId: 'user-7',
        roleId: 'role-1',
      }),
    });
    expect(rbac.invalidate).toHaveBeenCalledWith('user-7', 'org-1');
  });

  it('rejects a department from another organization', async () => {
    const { service, prisma, tx } = createService();
    prisma.designation.findFirst.mockResolvedValueOnce(row());
    prisma.department.findFirst.mockResolvedValue(null);

    await expect(
      service.update('des-1', { departmentId: 'dep-x' }, user),
    ).rejects.toThrow(NotFoundException);
    expect(tx.designation.update).not.toHaveBeenCalled();
  });

  it('leaves holders where they are when the department link is removed', async () => {
    const { service, prisma, tx } = createService();
    prisma.designation.findFirst.mockResolvedValueOnce(row({ departmentId: 'dep-1' }));
    tx.designation.update.mockResolvedValue(row());

    await service.update('des-1', { departmentId: null }, user);

    expect(tx.employee.updateMany).not.toHaveBeenCalled();
  });

  it('does not touch employees when only the status changes', async () => {
    const { service, prisma, tx } = createService();
    prisma.designation.findFirst.mockResolvedValueOnce(row());

    await service.update('des-1', { isActive: false }, user);

    expect(tx.employee.updateMany).not.toHaveBeenCalled();
    expect(tx.designation.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { isActive: false } }),
    );
  });

  it('returns 404 for a designation in another organization', async () => {
    const { service, prisma } = createService();
    prisma.designation.findFirst.mockResolvedValue(null);

    await expect(service.update('des-x', { name: 'Other' }, user)).rejects.toThrow(
      NotFoundException,
    );
    await expect(service.remove('des-x', user)).rejects.toThrow(NotFoundException);
    expect(prisma.designation.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: 'des-x', organizationId: 'org-1' }),
      }),
    );
  });

  it('refuses to delete a designation that employees still hold', async () => {
    const { service, prisma, tx } = createService();
    prisma.designation.findFirst.mockResolvedValue(row({ _count: { employees: 2 } }));

    await expect(service.remove('des-1', user)).rejects.toThrow(ConflictException);
    expect(tx.designation.delete).not.toHaveBeenCalled();
  });

  it('deletes an unused designation and audits it', async () => {
    const { service, prisma, tx, audit } = createService();
    prisma.designation.findFirst.mockResolvedValue(row());

    await service.remove('des-1', user);

    expect(tx.designation.delete).toHaveBeenCalledWith({ where: { id: 'des-1' } });
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'designation.deleted' }),
      tx,
    );
  });
});
