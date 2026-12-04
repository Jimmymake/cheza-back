import {
  BadRequestException,
  Injectable,
  NotFoundException,
  ForbiddenException,
} from '@nestjs/common';
import { EmploymentStatus, Prisma } from '@prisma/client';
import { PrismaService } from '@/prisma/prisma.service';
import { AuditService } from '@/modules/audit/audit.service';
import {
  InvitationOutcome,
  InvitationsService,
} from '@/modules/invitations/invitations.service';
import { OutboxService } from '@/modules/outbox/outbox.service';
import { RbacService } from '@/modules/rbac/rbac.service';
import { defaultRoleFor } from './default-departments';
import { DeleteVerificationService } from './delete-verification.service';
import { ensureDefaultRole } from './default-role';
import { AuthUser } from '@/types/auth-user.interface';
import { CreateEmployeeDto } from './dto/create-employee.dto';
import { UpdateEmployeeDto } from './dto/update-employee.dto';
import { EmployeeQueryDto } from './dto/employee-query.dto';

function isSuperAdmin(user: AuthUser): boolean {
  return user.roles.includes('SUPER_ADMIN');
}

export function formatEmployeeNumber(sequence: number): string {
  return `EMP-${String(sequence).padStart(4, '0')}`;
}

@Injectable()
export class EmployeesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
    private readonly invitations: InvitationsService,
    private readonly rbac: RbacService,
    private readonly deleteVerification: DeleteVerificationService,
  ) {}

  async findAll(organizationId: string, query: EmployeeQueryDto) {
    const page = Math.max(1, query.page ?? 1);
    const limit = Math.min(100, Math.max(1, query.limit ?? 50));
    const where: Prisma.EmployeeWhereInput = {
      organizationId,
      deletedAt: null,
      ...(query.departmentId ? { departmentId: query.departmentId } : {}),
      ...(query.status ? { employmentStatus: query.status } : {}),
    };

    const [items, total] = await Promise.all([
      this.prisma.employee.findMany({
        where,
        include: {
          department: { select: { id: true, name: true } },
          designation: { select: { id: true, name: true } },
          user: { select: { id: true, email: true, status: true } },
        },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.employee.count({ where }),
    ]);

    return {
      data: items,
      meta: { page, limit, total, totalPages: Math.ceil(total / limit) },
    };
  }

  async findOne(organizationId: string, id: string) {
    const employee = await this.prisma.employee.findFirst({
      where: { id, organizationId, deletedAt: null },
      include: {
        department: { select: { id: true, name: true } },
        designation: { select: { id: true, name: true } },
        user: { select: { id: true, email: true, status: true } },
        manager: { select: { id: true, firstName: true, lastName: true } },
      },
    });

    if (!employee) throw new NotFoundException('Employee not found');
    return employee;
  }

  async create(dto: CreateEmployeeDto, user: AuthUser) {
    const organizationId = user.organizationId;
    // New employees start active. Only Super Admin may choose otherwise.
    const status = isSuperAdmin(user)
      ? (dto.employmentStatus ?? EmploymentStatus.ACTIVE)
      : EmploymentStatus.ACTIVE;

    if (dto.departmentId) {
      await this.assertDepartment(organizationId, dto.departmentId);
    }
    if (dto.userId) {
      const membership = await this.prisma.organizationUser.findFirst({
        where: { organizationId, userId: dto.userId, status: 'ACTIVE' },
        select: { id: true },
      });
      if (!membership) {
        throw new NotFoundException('Linked user is not in this organization');
      }
    }
    if (dto.managerId) {
      await this.assertManager(organizationId, dto.managerId);
    }
    const title = await this.resolveTitle(organizationId, dto);
    const departmentId = title.departmentId ?? dto.departmentId;
    const department = departmentId
      ? await this.prisma.department.findFirst({
          where: { id: departmentId, organizationId },
          select: { name: true },
        })
      : null;
    const roleName = defaultRoleFor(
      department?.name,
      title.designationId ? title.jobTitle : null,
    );

    const createWith = (employeeNumber: string) =>
      this.prisma.$transaction(async (tx) => {
        const created = await tx.employee.create({
          data: {
            organizationId,
            userId: dto.userId,
            employeeNumber,
            firstName: dto.firstName,
            lastName: dto.lastName,
            email: dto.email,
            phone: dto.phone,
            departmentId,
            designationId: title.designationId ?? null,
            jobTitle: title.jobTitle,
            employmentStatus: status,
            hireDate: dto.hireDate ? new Date(dto.hireDate) : null,
            managerId: dto.managerId,
            createdById: user.userId,
            updatedById: user.userId,
          },
        });

        await this.audit.log(
          {
            organizationId,
            actorId: user.userId,
            action: 'employee.created',
            category: 'employee',
            targetType: 'employee',
            targetId: created.id,
            correlationId: user.requestId,
            metadata: {
              employeeNumber: created.employeeNumber,
              departmentId: created.departmentId,
            },
          },
          tx,
        );

        await this.outbox.enqueue(
          {
            organizationId,
            topic: 'employee.events',
            eventType: 'employee.created',
            eventKey: `${organizationId}:${created.id}`,
            actorId: user.userId,
            correlationId: user.requestId,
            payload: {
              employeeId: created.id,
              departmentId: created.departmentId,
              employmentStatus: created.employmentStatus,
            },
          },
          tx,
        );

        // An employee with an email gets a login and an invitation to set
        // its password. An explicitly linked user already has one.
        const invitation =
          created.email && !dto.userId
            ? await this.invitations.prepareForEmployee(tx, {
                organizationId,
                employeeId: created.id,
                email: created.email,
                firstName: created.firstName,
                lastName: created.lastName,
                roleName,
                invitedBy: user,
              })
            : undefined;

        return { created, invitation };
      });

    // The email goes out only after the employee is safely saved.
    const finish = async ({
      created,
      invitation,
    }: Awaited<ReturnType<typeof createWith>>) => {
      const outcome: InvitationOutcome =
        invitation === undefined
          ? 'none'
          : await this.invitations.deliver(invitation);
      return { ...created, invitation: outcome };
    };

    if (dto.employeeNumber) return finish(await createWith(dto.employeeNumber));

    // Two people adding employees at once can be given the same number; the
    // unique index rejects the second, which then simply takes the next one.
    for (let attempt = 1; ; attempt++) {
      try {
        return await finish(
          await createWith(await this.nextEmployeeNumber(organizationId)),
        );
      } catch (error) {
        const taken =
          error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === 'P2002' &&
          String(error.meta?.target).includes('employee_number');
        if (!taken || attempt >= 5) throw error;
      }
    }
  }

  /**
   * The next system number for an organization: EMP-0001, EMP-0002, ...
   * Deleted employees are counted too, so a number is never handed out twice.
   */
  private async nextEmployeeNumber(organizationId: string): Promise<string> {
    const [row] = await this.prisma.$queryRaw<Array<{ last: number }>>`
      SELECT COALESCE(MAX(CAST(SUBSTRING("employee_number" FROM 5) AS INTEGER)), 0)::int AS last
      FROM "employees"
      WHERE "organizationId" = ${organizationId}::uuid
        AND "employee_number" ~ '^EMP-[0-9]{1,9}$'
    `;
    return formatEmployeeNumber((row?.last ?? 0) + 1);
  }

  async update(id: string, dto: UpdateEmployeeDto, user: AuthUser) {
    const existing = await this.findOne(user.organizationId, id);
    // Making someone inactive or terminated is a Super Admin decision.
    const statusChanged =
      dto.employmentStatus !== undefined &&
      dto.employmentStatus !== existing.employmentStatus;
    if (statusChanged && !isSuperAdmin(user)) {
      throw new ForbiddenException({
        code: 'PERMISSION_DENIED',
        message: 'Only Super Admin can change employment status',
      });
    }
    if (dto.departmentId) {
      await this.assertDepartment(user.organizationId, dto.departmentId);
    }
    if (dto.managerId) {
      await this.assertManager(user.organizationId, dto.managerId, id);
      if (dto.managerId === id) {
        throw new BadRequestException('An employee cannot manage themselves');
      }
    }
    const title = await this.resolveTitle(
      user.organizationId,
      dto,
      existing.designationId,
    );

    const employee = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.employee.update({
        where: { id },
        data: {
          ...(dto.userId !== undefined ? { userId: dto.userId } : {}),
          ...(dto.employeeNumber !== undefined
            ? { employeeNumber: dto.employeeNumber }
            : {}),
          ...(dto.firstName !== undefined ? { firstName: dto.firstName } : {}),
          ...(dto.lastName !== undefined ? { lastName: dto.lastName } : {}),
          ...(dto.email !== undefined ? { email: dto.email } : {}),
          ...(dto.phone !== undefined ? { phone: dto.phone } : {}),
          ...(dto.departmentId !== undefined
            ? { departmentId: dto.departmentId }
            : {}),
          ...title,
          ...(statusChanged
            ? {
                employmentStatus: dto.employmentStatus,
                // The termination date follows the status.
                terminationDate:
                  dto.employmentStatus === EmploymentStatus.TERMINATED
                    ? new Date()
                    : null,
              }
            : {}),
          ...(dto.hireDate !== undefined
            ? { hireDate: new Date(dto.hireDate) }
            : {}),
          ...(dto.managerId !== undefined ? { managerId: dto.managerId } : {}),
          updatedById: user.userId,
        },
      });

      await this.audit.log(
        {
          organizationId: user.organizationId,
          actorId: user.userId,
          action: 'employee.updated',
          category: 'employee',
          targetType: 'employee',
          targetId: id,
          correlationId: user.requestId,
          metadata: { changedFields: Object.keys(dto) },
        },
        tx,
      );

      await this.outbox.enqueue(
        {
          organizationId: user.organizationId,
          topic: 'employee.events',
          eventType: 'employee.updated',
          eventKey: `${user.organizationId}:${id}`,
          actorId: user.userId,
          correlationId: user.requestId,
          payload: { employeeId: id, changedFields: Object.keys(dto) },
        },
        tx,
      );

      // A new department or designation can bring a role with it.
      const placed = await tx.employee.findUniqueOrThrow({
        where: { id },
        select: {
          department: { select: { name: true } },
          designation: { select: { name: true } },
        },
      });
      const roleAdded = await ensureDefaultRole(tx, {
        organizationId: user.organizationId,
        userId: updated.userId,
        departmentName: placed.department?.name,
        designationName: placed.designation?.name,
        assignedBy: user.userId,
      });

      return { updated, roleAdded };
    });

    if (employee.roleAdded && employee.updated.userId) {
      await this.rbac.invalidate(employee.updated.userId, user.organizationId);
    }
    return employee.updated;
  }

  /** Sends the invitation again to an employee who has not set a password. */
  async resendInvitation(id: string, user: AuthUser) {
    return { invitation: await this.invitations.resend(id, user) };
  }

  /** Step one of deleting: emails a one-time code to the person deleting. */
  async sendDeleteCode(id: string, user: AuthUser) {
    const employee = await this.findOne(user.organizationId, id);
    return this.deleteVerification.send(employee, user);
  }

  /** Step two: deletes, but only with the code from `sendDeleteCode`. */
  async remove(id: string, code: string, user: AuthUser) {
    await this.findOne(user.organizationId, id);
    await this.deleteVerification.verify(id, code, user);

    await this.prisma.$transaction(async (tx) => {
      await tx.employee.update({
        where: { id },
        // The login is released so the same email can be added again later.
        data: { deletedAt: new Date(), userId: null, updatedById: user.userId },
      });
      await this.audit.log(
        {
          organizationId: user.organizationId,
          actorId: user.userId,
          action: 'employee.deleted',
          category: 'employee',
          targetType: 'employee',
          targetId: id,
          correlationId: user.requestId,
        },
        tx,
      );
      await this.outbox.enqueue(
        {
          organizationId: user.organizationId,
          topic: 'employee.events',
          eventType: 'employee.deleted',
          eventKey: `${user.organizationId}:${id}`,
          actorId: user.userId,
          correlationId: user.requestId,
          payload: { employeeId: id },
        },
        tx,
      );
    });

    await this.deleteVerification.consume(id, user);
    return { message: 'Employee deleted' };
  }

  /** The organization's departments, with how many employees are in each. */
  async listDepartments(organizationId: string) {
    const departments = await this.prisma.department.findMany({
      where: { organizationId, isActive: true },
      include: {
        _count: { select: { employees: { where: { deletedAt: null } } } },
      },
      orderBy: { name: 'asc' },
    });
    return departments.map(({ _count, ...department }) => ({
      ...department,
      employeeCount: _count.employees,
    }));
  }

  /**
   * Works out the designation, job title and department to store, keeping
   * them in step: a designation sets the title to its name and, when it names
   * a department, the department too. Removing the designation clears the
   * title, and a free-text title on its own unlinks any designation.
   *
   * `currentDesignationId` is the designation the employee already holds (on
   * update), so a department sent on its own cannot contradict it.
   */
  private async resolveTitle(
    organizationId: string,
    dto: { designationId?: string | null; jobTitle?: string },
    currentDesignationId?: string | null,
  ): Promise<{
    designationId?: string | null;
    jobTitle?: string | null;
    departmentId?: string;
  }> {
    if (dto.designationId) {
      const designation = await this.prisma.designation.findFirst({
        where: { id: dto.designationId, organizationId },
        select: { id: true, name: true, departmentId: true },
      });
      if (!designation) throw new NotFoundException('Designation not found');
      return {
        designationId: designation.id,
        jobTitle: designation.name,
        ...(designation.departmentId
          ? { departmentId: designation.departmentId }
          : {}),
      };
    }
    if (dto.jobTitle !== undefined) {
      return { designationId: null, jobTitle: dto.jobTitle.trim() || null };
    }
    if (dto.designationId === null) {
      return { designationId: null, jobTitle: null };
    }
    if (currentDesignationId) {
      const current = await this.prisma.designation.findFirst({
        where: { id: currentDesignationId, organizationId },
        select: { departmentId: true },
      });
      if (current?.departmentId) return { departmentId: current.departmentId };
    }
    return {};
  }

  private async assertDepartment(organizationId: string, id: string) {
    const department = await this.prisma.department.findFirst({
      where: { id, organizationId, isActive: true },
      select: { id: true },
    });
    if (!department) throw new NotFoundException('Department not found');
  }

  private async assertManager(
    organizationId: string,
    managerId: string,
    employeeId?: string,
  ) {
    const manager = await this.prisma.employee.findFirst({
      where: {
        id: employeeId ? { equals: managerId, not: employeeId } : managerId,
        organizationId,
        deletedAt: null,
      },
      select: { id: true },
    });
    if (!manager) {
      throw new NotFoundException('Manager not found in this organization');
    }
  }
}
