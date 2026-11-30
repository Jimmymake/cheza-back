import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { EmploymentStatus, Prisma } from '@prisma/client';
import { PrismaService } from '@/prisma/prisma.service';
import { AuditService } from '@/modules/audit/audit.service';
import { OutboxService } from '@/modules/outbox/outbox.service';
import { AuthUser } from '@/types/auth-user.interface';
import { CreateEmployeeDto } from './dto/create-employee.dto';
import { UpdateEmployeeDto } from './dto/update-employee.dto';
import { CreateDepartmentDto } from './dto/create-department.dto';
import { EmployeeQueryDto } from './dto/employee-query.dto';

@Injectable()
export class EmployeesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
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
          user: { select: { id: true, email: true } },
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
        user: { select: { id: true, email: true } },
        manager: { select: { id: true, firstName: true, lastName: true } },
      },
    });

    if (!employee) throw new NotFoundException('Employee not found');
    return employee;
  }

  async create(dto: CreateEmployeeDto, user: AuthUser) {
    const organizationId = user.organizationId;
    const status = dto.employmentStatus ?? EmploymentStatus.ACTIVE;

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

    const employee = await this.prisma.$transaction(async (tx) => {
      const created = await tx.employee.create({
        data: {
          organizationId,
          userId: dto.userId,
          employeeNumber: dto.employeeNumber,
          firstName: dto.firstName,
          lastName: dto.lastName,
          email: dto.email,
          phone: dto.phone,
          departmentId: dto.departmentId,
          jobTitle: dto.jobTitle,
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

      return created;
    });

    return employee;
  }

  async update(id: string, dto: UpdateEmployeeDto, user: AuthUser) {
    await this.findOne(user.organizationId, id);
    if (dto.departmentId) {
      await this.assertDepartment(user.organizationId, dto.departmentId);
    }
    if (dto.managerId) {
      await this.assertManager(user.organizationId, dto.managerId, id);
      if (dto.managerId === id) {
        throw new BadRequestException('An employee cannot manage themselves');
      }
    }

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
          ...(dto.jobTitle !== undefined ? { jobTitle: dto.jobTitle } : {}),
          ...(dto.employmentStatus !== undefined
            ? { employmentStatus: dto.employmentStatus }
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

      return updated;
    });

    return employee;
  }

  async remove(id: string, user: AuthUser) {
    await this.findOne(user.organizationId, id);

    await this.prisma.$transaction(async (tx) => {
      await tx.employee.update({
        where: { id },
        data: { deletedAt: new Date(), updatedById: user.userId },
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

    return { message: 'Employee deleted' };
  }

  async listDepartments(organizationId: string) {
    return this.prisma.department.findMany({
      where: { organizationId, isActive: true },
      orderBy: { name: 'asc' },
    });
  }

  async createDepartment(dto: CreateDepartmentDto, user: AuthUser) {
    if (dto.parentId) {
      const parent = await this.prisma.department.findFirst({
        where: {
          id: dto.parentId,
          organizationId: user.organizationId,
          isActive: true,
        },
        select: { id: true },
      });
      if (!parent) throw new NotFoundException('Parent department not found');
    }
    if (dto.headId) {
      const head = await this.prisma.organizationUser.findFirst({
        where: {
          userId: dto.headId,
          organizationId: user.organizationId,
          status: 'ACTIVE',
        },
        select: { id: true },
      });
      if (!head) {
        throw new NotFoundException('Department head is not an active member');
      }
    }

    const department = await this.prisma.$transaction(async (tx) => {
      const created = await tx.department.create({
        data: {
          organizationId: user.organizationId,
          name: dto.name,
          parentId: dto.parentId,
          headId: dto.headId,
        },
      });
      await this.audit.log(
        {
          organizationId: user.organizationId,
          actorId: user.userId,
          action: 'department.created',
          category: 'department',
          targetType: 'department',
          targetId: created.id,
          correlationId: user.requestId,
          metadata: { name: created.name },
        },
        tx,
      );
      return created;
    });

    return department;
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
