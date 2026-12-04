import { BadRequestException, NotFoundException } from '@nestjs/common';
import { TicketsService, formatTicketNumber } from './tickets.service';
import { AuthUser } from '@/types/auth-user.interface';

function createService() {
  const tx = {
    ticket: { create: jest.fn(), update: jest.fn() },
    ticketComment: { create: jest.fn().mockResolvedValue({ id: 'c-1' }) },
  };
  const prisma = {
    ticket: {
      findMany: jest.fn().mockResolvedValue([]),
      findFirst: jest.fn(),
      count: jest.fn().mockResolvedValue(0),
      aggregate: jest.fn().mockResolvedValue({ _max: { sequence: 7 } }),
    },
    $transaction: jest.fn((run: (client: typeof tx) => unknown) => run(tx)),
  };
  const audit = { log: jest.fn() };
  const service = new TicketsService(prisma as never, audit as never);
  return { service, prisma, tx, audit };
}

function createUser(overrides: Partial<AuthUser> = {}): AuthUser {
  return {
    userId: 'user-1',
    organizationId: 'org-1',
    roles: ['TELEMARKETER'],
    permissions: ['ticket:read', 'ticket:create'],
    requestId: 'req-1',
    ...overrides,
  } as AuthUser;
}

const open = {
  id: 't-1',
  sequence: 3,
  status: 'OPEN',
  priority: 'NORMAL',
  category: 'DEPOSIT',
  resolution: null,
  assignedToId: null,
};

describe('TicketsService', () => {
  it('formats ticket numbers', () => {
    expect(formatTicketNumber(12)).toBe('TKT-0012');
  });

  it('shows a person without ticket:read:all only tickets they raised or hold', async () => {
    const { service, prisma } = createService();

    await service.findAll({}, createUser());

    expect(prisma.ticket.findMany.mock.calls[0][0].where).toEqual({
      AND: [
        {
          organizationId: 'org-1',
          OR: [{ createdById: 'user-1' }, { assignedToId: 'user-1' }],
        },
      ],
    });
  });

  it('shows every ticket in the organization with ticket:read:all', async () => {
    const { service, prisma } = createService();

    await service.findAll(
      {},
      createUser({ permissions: ['ticket:read', 'ticket:read:all'] }),
    );

    expect(prisma.ticket.findMany.mock.calls[0][0].where).toEqual({
      AND: [{ organizationId: 'org-1' }],
    });
  });

  it('does not open a ticket outside the caller\'s scope', async () => {
    const { service, prisma } = createService();
    prisma.ticket.findFirst.mockResolvedValue(null);

    await expect(service.findOne('t-9', createUser())).rejects.toThrow(
      NotFoundException,
    );
  });

  it('numbers a new ticket after the last one and stores the phone normalized', async () => {
    const { service, tx, audit } = createService();
    tx.ticket.create.mockResolvedValue({ id: 't-8', sequence: 8, category: 'DEPOSIT', priority: 'NORMAL' });

    const ticket = await service.create(
      {
        playerPhone: '0712 345 678',
        category: 'DEPOSIT',
        subject: 'Deposit missing',
        description: 'Paid but balance did not change',
      },
      createUser(),
    );

    expect(tx.ticket.create.mock.calls[0][0].data).toMatchObject({
      organizationId: 'org-1',
      sequence: 8,
      playerPhone: '254712345678',
      createdById: 'user-1',
    });
    expect(ticket.number).toBe('TKT-0008');
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'ticket.created', category: 'ticket' }),
      tx,
    );
  });

  it('rejects a phone number it cannot read', async () => {
    const { service, tx } = createService();

    await expect(
      service.create(
        { playerPhone: 'abc', category: 'OTHER', subject: 'Help', description: 'Help me' },
        createUser(),
      ),
    ).rejects.toThrow(BadRequestException);
    expect(tx.ticket.create).not.toHaveBeenCalled();
  });

  it('needs a resolution note before a ticket is marked resolved', async () => {
    const { service, prisma, tx } = createService();
    prisma.ticket.findFirst.mockResolvedValue(open);

    await expect(
      service.update('t-1', { status: 'RESOLVED' }, createUser()),
    ).rejects.toMatchObject({ response: { code: 'RESOLUTION_REQUIRED' } });
    expect(tx.ticket.update).not.toHaveBeenCalled();
  });

  it('does not change a closed ticket', async () => {
    const { service, prisma } = createService();
    prisma.ticket.findFirst.mockResolvedValue({ ...open, status: 'CLOSED' });

    await expect(
      service.update('t-1', { priority: 'HIGH' }, createUser()),
    ).rejects.toMatchObject({ response: { code: 'TICKET_CLOSED' } });
  });
});
