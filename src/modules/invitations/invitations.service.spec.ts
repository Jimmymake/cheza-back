import {
  ConflictException,
  GoneException,
  NotFoundException,
} from '@nestjs/common';
import * as argon2 from 'argon2';
import { hashToken } from '@/common/utils/crypto';
import type { AuthUser } from '@/types/auth-user.interface';
import { InvitationsService } from './invitations.service';

const admin: AuthUser = {
  userId: 'admin-1',
  sessionId: 'session-1',
  organizationId: 'org-1',
  roles: ['SUPER_ADMIN'],
  permissions: [],
  requestId: 'request-1',
};

const input = {
  organizationId: 'org-1',
  employeeId: 'emp-1',
  email: ' Jane@Example.com ',
  firstName: 'Jane',
  lastName: 'Doe',
  roleName: 'FINANCE',
  invitedBy: admin,
};

function createService(config: Record<string, unknown> = {}) {
  const tx = {
    user: {
      findFirst: jest.fn().mockResolvedValue(null),
      create: jest.fn(({ data }) => Promise.resolve({ id: 'user-1', ...data })),
      update: jest.fn().mockResolvedValue({}),
    },
    employee: {
      findFirst: jest.fn().mockResolvedValue(null),
      update: jest.fn().mockResolvedValue({}),
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    organizationUser: {
      upsert: jest.fn().mockResolvedValue({}),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    role: { findUnique: jest.fn().mockResolvedValue({ id: 'role-finance' }) },
    userRole: {
      findFirst: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockResolvedValue({}),
    },
    userInvitation: {
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
      create: jest.fn().mockResolvedValue({}),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    organization: {
      findUniqueOrThrow: jest.fn().mockResolvedValue({ name: 'Cheza' }),
    },
  };
  const prisma = {
    userInvitation: { findUnique: jest.fn() },
    $transaction: jest.fn((fn: (client: typeof tx) => unknown) =>
      Promise.resolve(fn(tx)),
    ),
  };
  const audit = { log: jest.fn().mockResolvedValue(undefined) };
  const mail = { send: jest.fn().mockResolvedValue(undefined) };
  const configService = {
    get: (key: string) =>
      ({ 'app.frontendUrl': 'https://app.example.com/', 'app.inviteTtlHours': 72, ...config })[key],
  };
  const service = new InvitationsService(
    prisma as never,
    audit as never,
    mail as never,
    configService as never,
  );
  return { service, prisma, tx, audit, mail };
}

function storedInvitation(overrides: Record<string, unknown> = {}) {
  return {
    id: 'inv-1',
    userId: 'user-1',
    organizationId: 'org-1',
    acceptedAt: null,
    expiresAt: new Date(Date.now() + 3_600_000),
    user: { email: 'jane@example.com', firstName: 'Jane', status: 'INVITED' },
    organization: { name: 'Cheza' },
    ...overrides,
  };
}

describe('InvitationsService.prepareForEmployee', () => {
  it('creates an account that cannot log in, a role, and a hashed invitation', async () => {
    const { service, tx, audit } = createService();

    const invitation = await service.prepareForEmployee(tx as never, input);

    const created = tx.user.create.mock.calls[0][0].data;
    expect(created).toMatchObject({ email: 'jane@example.com', status: 'INVITED' });
    expect(created.passwordHash).toMatch(/^\$argon2/);
    expect(tx.organizationUser.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({ organizationId: 'org-1', status: 'INVITED' }),
      }),
    );
    expect(tx.userRole.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ organizationId: 'org-1', roleId: 'role-finance' }),
    });
    expect(tx.employee.update).toHaveBeenCalledWith({
      where: { id: 'emp-1' },
      data: { userId: 'user-1' },
    });

    // Only the hash is stored; the token exists only in the returned value.
    const stored = tx.userInvitation.create.mock.calls[0][0].data;
    expect(invitation?.token).toBeTruthy();
    expect(stored.tokenHash).toBe(hashToken(invitation!.token));
    expect(JSON.stringify(stored)).not.toContain(invitation!.token);
    expect(JSON.stringify(audit.log.mock.calls)).not.toContain(invitation!.token);
    expect(invitation).toMatchObject({ email: 'jane@example.com', organizationName: 'Cheza' });
  });

  it('links an existing working login without inviting it again', async () => {
    const { service, tx } = createService();
    tx.user.findFirst.mockResolvedValue({ id: 'user-9', email: 'jane@example.com', status: 'ACTIVE' });

    const invitation = await service.prepareForEmployee(tx as never, input);

    expect(invitation).toBeNull();
    expect(tx.user.create).not.toHaveBeenCalled();
    expect(tx.userInvitation.create).not.toHaveBeenCalled();
    expect(tx.employee.update).toHaveBeenCalledWith({
      where: { id: 'emp-1' },
      data: { userId: 'user-9' },
    });
  });

  it('frees an email held by a deleted employee so it can be added again', async () => {
    const { service, tx } = createService();
    tx.user.findFirst.mockResolvedValue({
      id: 'user-9',
      email: 'jane.doe@cheza.co.ke',
      firstName: 'Jane',
      lastName: 'Doe',
      status: 'ACTIVE',
    });

    await service.prepareForEmployee(tx as never, input);

    expect(tx.employee.updateMany).toHaveBeenCalledWith({
      where: {
        organizationId: 'org-1',
        userId: 'user-9',
        deletedAt: { not: null },
      },
      data: { userId: null },
    });
  });

  it('refuses an email that already belongs to another employee', async () => {
    const { service, tx } = createService();
    tx.user.findFirst.mockResolvedValue({ id: 'user-9', status: 'ACTIVE' });
    tx.employee.findFirst.mockResolvedValue({ id: 'emp-other' });

    await expect(service.prepareForEmployee(tx as never, input)).rejects.toThrow(
      ConflictException,
    );
  });

  it('gives no role when none fits', async () => {
    const { service, tx } = createService();
    await service.prepareForEmployee(tx as never, { ...input, roleName: null });
    expect(tx.userRole.create).not.toHaveBeenCalled();
  });
});

describe('InvitationsService.deliver', () => {
  const pending = {
    email: 'jane@example.com',
    firstName: 'Jane',
    organizationName: 'Cheza',
    token: 'tok en+/=',
    expiresAt: new Date(),
  };

  it('emails a link to the frontend with the token', async () => {
    const { service, mail } = createService();

    await expect(service.deliver(pending)).resolves.toBe('sent');

    const sent = mail.send.mock.calls[0][0];
    expect(sent.to).toBe('jane@example.com');
    expect(sent.body).toContain(
      'https://app.example.com/accept-invite?token=tok%20en%2B%2F%3D',
    );
    expect(sent.body).toContain('3 day(s)');
  });

  it('reports a mail failure instead of throwing', async () => {
    const { service, mail } = createService();
    mail.send.mockRejectedValue(new Error('provider down'));
    await expect(service.deliver(pending)).resolves.toBe('failed');
  });

  it('sends nothing when no invitation is needed', async () => {
    const { service, mail } = createService();
    await expect(service.deliver(null)).resolves.toBe('existing_user');
    expect(mail.send).not.toHaveBeenCalled();
  });
});

describe('InvitationsService.accept', () => {
  it('looks the invitation up by the hash of the token', async () => {
    const { service, prisma } = createService();
    prisma.userInvitation.findUnique.mockResolvedValue(storedInvitation());

    await service.preview('the-token');

    expect(prisma.userInvitation.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { tokenHash: hashToken('the-token') } }),
    );
  });

  it('sets the password and activates the account and membership', async () => {
    const { service, prisma, tx } = createService();
    prisma.userInvitation.findUnique.mockResolvedValue(storedInvitation());

    await service.accept('the-token', 'a-long-enough-password');

    const data = tx.user.update.mock.calls[0][0].data;
    expect(data.status).toBe('ACTIVE');
    await expect(argon2.verify(data.passwordHash, 'a-long-enough-password')).resolves.toBe(true);
    expect(tx.organizationUser.updateMany).toHaveBeenCalledWith({
      where: { userId: 'user-1', status: 'INVITED' },
      data: { status: 'ACTIVE' },
    });
    expect(tx.userInvitation.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'inv-1', acceptedAt: null } }),
    );
  });

  it.each([
    ['unknown', null],
    ['already used', storedInvitation({ acceptedAt: new Date() })],
    ['account already active', storedInvitation({ user: { status: 'ACTIVE' } })],
  ])('rejects a link that is %s', async (_label, stored) => {
    const { service, prisma, tx } = createService();
    prisma.userInvitation.findUnique.mockResolvedValue(stored);

    await expect(service.accept('the-token', 'a-long-enough-password')).rejects.toThrow(
      NotFoundException,
    );
    expect(tx.user.update).not.toHaveBeenCalled();
  });

  it('rejects an expired link', async () => {
    const { service, prisma } = createService();
    prisma.userInvitation.findUnique.mockResolvedValue(
      storedInvitation({ expiresAt: new Date(Date.now() - 1000) }),
    );
    await expect(service.accept('the-token', 'a-long-enough-password')).rejects.toThrow(
      GoneException,
    );
  });

  it('lets only one of two simultaneous submissions win', async () => {
    const { service, prisma, tx } = createService();
    prisma.userInvitation.findUnique.mockResolvedValue(storedInvitation());
    tx.userInvitation.updateMany.mockResolvedValue({ count: 0 });

    await expect(service.accept('the-token', 'a-long-enough-password')).rejects.toThrow(
      NotFoundException,
    );
    expect(tx.user.update).not.toHaveBeenCalled();
  });
});

describe('InvitationsService password reset', () => {
  const actor = {
    userId: 'admin-1',
    organizationId: 'org-1',
    roles: ['SUPER_ADMIN'],
    permissions: ['user:update'],
    requestId: 'req-1',
  } as never;

  function withMember(status: string) {
    const made = createService();
    Object.assign(made.prisma, {
      organizationUser: {
        findFirst: jest.fn().mockResolvedValue({
          user: { id: 'user-1', email: 'jane@example.com', firstName: 'Jane', status },
        }),
      },
    });
    return made;
  }

  it('emails a one-hour reset link and stores only its hash', async () => {
    const { service, tx, mail, audit } = withMember('ACTIVE');

    const result = await service.sendPasswordReset('org-1', 'user-1', actor);

    const stored = tx.userInvitation.create.mock.calls[0][0].data;
    expect(stored.purpose).toBe('PASSWORD_RESET');
    const minutes = (stored.expiresAt.getTime() - Date.now()) / 60_000;
    expect(minutes).toBeGreaterThan(58);
    expect(minutes).toBeLessThanOrEqual(60);

    const body = mail.send.mock.calls[0][0].body as string;
    const token = /reset-password\?token=([^\s]+)/.exec(body)?.[1] ?? '';
    expect(token.length).toBeGreaterThan(20);
    expect(stored.tokenHash).not.toContain(decodeURIComponent(token));
    expect(result).toEqual({
      outcome: 'sent',
      sentTo: 'j***@example.com',
      expiresInMinutes: 60,
    });
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'user.password_reset_sent' }),
      tx,
    );
  });

  it('refuses someone who has not created a password yet', async () => {
    const { service, mail } = withMember('INVITED');

    await expect(
      service.sendPasswordReset('org-1', 'user-1', actor),
    ).rejects.toMatchObject({ response: { code: 'NO_PASSWORD_YET' } });
    expect(mail.send).not.toHaveBeenCalled();
  });

  it('refuses an account that is not active', async () => {
    const { service } = withMember('SUSPENDED');

    await expect(
      service.sendPasswordReset('org-1', 'user-1', actor),
    ).rejects.toMatchObject({ response: { code: 'USER_NOT_ACTIVE' } });
  });

  it('does not let an admin of another organization send one', async () => {
    const { service } = withMember('ACTIVE');

    await expect(
      service.sendPasswordReset('org-2', 'user-1', {
        userId: 'admin-2',
        organizationId: 'org-1',
        roles: ['FINANCE'],
        permissions: ['user:update'],
        requestId: 'req-2',
      } as never),
    ).rejects.toMatchObject({ response: { code: 'ORGANIZATION_ACCESS_DENIED' } });
  });

  it('changes the password, keeps the status and signs the person out everywhere', async () => {
    const { service, prisma, tx, audit } = createService();
    Object.assign(tx, {
      session: { updateMany: jest.fn().mockResolvedValue({ count: 2 }) },
      refreshToken: { updateMany: jest.fn().mockResolvedValue({ count: 2 }) },
    });
    prisma.userInvitation.findUnique.mockResolvedValue(
      storedInvitation({
        purpose: 'PASSWORD_RESET',
        user: { email: 'jane@example.com', firstName: 'Jane', status: 'ACTIVE' },
      }),
    );

    const result = await service.accept('t'.repeat(40), 'a-new-long-password');

    const data = tx.user.update.mock.calls[0][0].data;
    expect(data.passwordHash).toMatch(/^\$argon2/);
    expect(data).not.toHaveProperty('status');
    expect(data).toMatchObject({ failedLoginAttempts: 0, lockedUntil: null });
    const sessions = (tx as never as { session: { updateMany: jest.Mock } }).session;
    expect(sessions.updateMany).toHaveBeenCalledWith({
      where: { userId: 'user-1', status: 'ACTIVE' },
      data: expect.objectContaining({ status: 'REVOKED' }),
    });
    expect(tx.organizationUser.updateMany).not.toHaveBeenCalled();
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'user.password_reset' }),
      tx,
    );
    expect(result.message).toMatch(/Password changed/);
  });

  it('rejects a reset link once the account is no longer active', async () => {
    const { service, prisma } = createService();
    prisma.userInvitation.findUnique.mockResolvedValue(
      storedInvitation({
        purpose: 'PASSWORD_RESET',
        user: { email: 'jane@example.com', firstName: 'Jane', status: 'SUSPENDED' },
      }),
    );

    await expect(
      service.accept('t'.repeat(40), 'a-new-long-password'),
    ).rejects.toMatchObject({ response: { code: 'INVITATION_INVALID' } });
  });

  it('rejects an invitation link for an account that already works', async () => {
    const { service, prisma } = createService();
    prisma.userInvitation.findUnique.mockResolvedValue(
      storedInvitation({
        purpose: 'INVITE',
        user: { email: 'jane@example.com', firstName: 'Jane', status: 'ACTIVE' },
      }),
    );

    await expect(
      service.accept('t'.repeat(40), 'a-new-long-password'),
    ).rejects.toMatchObject({ response: { code: 'INVITATION_INVALID' } });
  });
});
