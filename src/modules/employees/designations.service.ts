import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '@/prisma/prisma.service';
import { AuditService } from '@/modules/audit/audit.service';
import { RbacService } from '@/modules/rbac/rbac.service';
import { AuthUser } from '@/types/auth-user.interface';
import { ensureDefaultRole } from './default-role';
import {
  CreateDesignationDto,
  UpdateDesignationDto,
} from './dto/designation.dto';

const WITH_EMPLOYEE_COUNT = {
  department: { select: { id: true, name: true } },
  _count: { select: { employees: { where: { deletedAt: null } } } },
} satisfies Prisma.DesignationInclude;

type DesignationWithCount = Prisma.DesignationGetPayload<{
  include: typeof WITH_EMPLOYEE_COUNT;
}>;

function present({ _count, ...designation }: DesignationWithCount) {
  return { ...designation, employeeCount: _count.employees };
}

@Injectable()
export class DesignationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly rbac: RbacService,
  ) {}

  /** Every designation in the organization, with how many employees hold it. */
  async list(organizationId: string) {
    const designations = await this.prisma.designation.findMany({
      where: { organizationId },
      include: WITH_EMPLOYEE_COUNT,
      orderBy: { name: 'asc' },
    });
    return designations.map(present);
  }

  async create(dto: CreateDesignationDto, user: AuthUser) {
    const organizationId = user.organizationId;
    await this.assertNameFree(organizationId, dto.name);
    if (dto.departmentId) {
      await this.assertDepartment(organizationId, dto.departmentId);
    }

    const designation = await this.prisma
      .$transaction(async (tx) => {
        const created = await tx.designation.create({
          data: {
            organizationId,
            name: dto.name,
            description: dto.description || null,
            departmentId: dto.departmentId ?? null,
          },
          include: WITH_EMPLOYEE_COUNT,
        });
        await this.audit.log(
          {
            organizationId,
            actorId: user.userId,
            action: 'designation.created',
            category: 'designation',
            targetType: 'designation',
            targetId: created.id,
            correlationId: user.requestId,
            metadata: { name: created.name },
          },
          tx,
        );
        return created;
      })
      .catch(rethrowDuplicate);

    return present(designation);
  }

  /**
   * Renames, describes, (de)activates, or moves a designation. A rename is
   * copied to the job title of every employee holding it, and a new department
   * moves them all there, so employees never disagree with their designation.
   */
  async update(id: string, dto: UpdateDesignationDto, user: AuthUser) {
    const organizationId = user.organizationId;
    const existing = await this.prisma.designation.findFirst({
      where: { id, organizationId },
    });
    if (!existing) throw new NotFoundException('Designation not found');

    const renamed = dto.name !== undefined && dto.name !== existing.name;
    if (renamed) await this.assertNameFree(organizationId, dto.name!, id);
    const moved =
      dto.departmentId !== undefined &&
      dto.departmentId !== existing.departmentId;
    if (moved && dto.departmentId) {
      await this.assertDepartment(organizationId, dto.departmentId);
    }

    const usersWithNewRole: string[] = [];
    const designation = await this.prisma
      .$transaction(async (tx) => {
        const updated = await tx.designation.update({
          where: { id },
          data: {
            ...(dto.name !== undefined ? { name: dto.name } : {}),
            ...(dto.description !== undefined
              ? { description: dto.description || null }
              : {}),
            ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
            ...(dto.departmentId !== undefined
              ? { departmentId: dto.departmentId }
              : {}),
          },
          include: WITH_EMPLOYEE_COUNT,
        });
        // Holders follow the designation: its name is their job title and,
        // when it names a department, that is their department.
        if (renamed || (moved && updated.departmentId)) {
          await tx.employee.updateMany({
            where: { organizationId, designationId: id },
            data: {
              ...(renamed ? { jobTitle: updated.name } : {}),
              ...(moved && updated.departmentId
                ? { departmentId: updated.departmentId }
                : {}),
            },
          });
        }
        // Their logins get the role that goes with the new place of work.
        if (renamed || moved) {
          const holders = await tx.employee.findMany({
            where: {
              organizationId,
              designationId: id,
              deletedAt: null,
              userId: { not: null },
            },
            select: { userId: true, department: { select: { name: true } } },
          });
          for (const holder of holders) {
            const added = await ensureDefaultRole(tx, {
              organizationId,
              userId: holder.userId,
              departmentName: holder.department?.name,
              designationName: updated.name,
              assignedBy: user.userId,
            });
            if (added && holder.userId) usersWithNewRole.push(holder.userId);
          }
        }
        await this.audit.log(
          {
            organizationId,
            actorId: user.userId,
            action: 'designation.updated',
            category: 'designation',
            targetType: 'designation',
            targetId: id,
            correlationId: user.requestId,
            metadata: {
              changedFields: Object.keys(dto).filter(
                (key) => dto[key as keyof UpdateDesignationDto] !== undefined,
              ),
              ...(renamed ? { previousName: existing.name } : {}),
            },
          },
          tx,
        );
        return updated;
      })
      .catch(rethrowDuplicate);

    for (const userId of usersWithNewRole) {
      await this.rbac.invalidate(userId, organizationId);
    }
    return present(designation);
  }

  /** Only unused designations can be deleted; used ones can be deactivated. */
  async remove(id: string, user: AuthUser) {
    const organizationId = user.organizationId;
    const existing = await this.prisma.designation.findFirst({
      where: { id, organizationId },
      include: WITH_EMPLOYEE_COUNT,
    });
    if (!existing) throw new NotFoundException('Designation not found');
    if (existing._count.employees > 0) {
      throw new ConflictException({
        code: 'DESIGNATION_IN_USE',
        message: `${existing._count.employees} employee(s) hold this designation. Move them to another one, or make it inactive instead.`,
      });
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.designation.delete({ where: { id } });
      await this.audit.log(
        {
          organizationId,
          actorId: user.userId,
          action: 'designation.deleted',
          category: 'designation',
          targetType: 'designation',
          targetId: id,
          correlationId: user.requestId,
          metadata: { name: existing.name },
        },
        tx,
      );
    });

    return { message: 'Designation deleted' };
  }

  private async assertDepartment(organizationId: string, id: string) {
    const department = await this.prisma.department.findFirst({
      where: { id, organizationId, isActive: true },
      select: { id: true },
    });
    if (!department) throw new NotFoundException('Department not found');
  }

  /** Names are unique per organization, ignoring case ("HR" = "hr"). */
  private async assertNameFree(
    organizationId: string,
    name: string,
    exceptId?: string,
  ) {
    const clash = await this.prisma.designation.findFirst({
      where: {
        organizationId,
        name: { equals: name, mode: 'insensitive' },
        ...(exceptId ? { id: { not: exceptId } } : {}),
      },
      select: { id: true },
    });
    if (clash) throw duplicate();
  }
}

function duplicate() {
  return new ConflictException({
    code: 'DESIGNATION_EXISTS',
    message: 'A designation with this name already exists',
  });
}

/** Two requests can pass the name check together; the unique index decides. */
function rethrowDuplicate(error: unknown): never {
  if (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === 'P2002'
  ) {
    throw duplicate();
  }
  throw error;
}
