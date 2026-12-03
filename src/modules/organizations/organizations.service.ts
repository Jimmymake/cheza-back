import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '@/prisma/prisma.service';
import { AuditService } from '@/modules/audit/audit.service';
import { RbacService } from '@/modules/rbac/rbac.service';
import { AuthUser } from '@/types/auth-user.interface';
import {
  DEFAULT_DEPARTMENTS,
  DEFAULT_DESIGNATIONS,
} from '@/modules/employees/default-departments';
import { CreateOrganizationDto } from './dto/create-organization.dto';
import { PermissionOverrideDto } from './dto/permission-override.dto';

@Injectable()
export class OrganizationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly rbac: RbacService,
  ) {}

  async listForUser(userId: string) {
    const memberships = await this.prisma.organizationUser.findMany({
      where: { userId, status: 'ACTIVE' },
      include: {
        organization: {
          select: { id: true, name: true, slug: true, status: true },
        },
      },
    });

    return Promise.all(
      memberships.map(async (membership) => ({
        ...membership.organization,
        isDefault: membership.isDefault,
        roles: await this.rbac.getRoleNames(userId, membership.organizationId),
      })),
    );
  }

  async create(dto: CreateOrganizationDto, user: AuthUser) {
    const organization = await this.prisma.$transaction(async (tx) => {
      const created = await tx.organization.create({
        data: { name: dto.name, slug: dto.slug },
      });
      const departments = await tx.department.createManyAndReturn({
        data: DEFAULT_DEPARTMENTS.map((name) => ({
          organizationId: created.id,
          name,
        })),
        select: { id: true, name: true },
      });
      await tx.designation.createMany({
        data: DEFAULT_DESIGNATIONS.map((item) => ({
          organizationId: created.id,
          name: item.name,
          description: item.description,
          departmentId: departments.find(
            (department) => department.name === item.department,
          )?.id,
        })),
      });
      await tx.organizationUser.create({
        data: {
          organizationId: created.id,
          userId: user.userId,
          status: 'ACTIVE',
          isDefault: true,
        },
      });
      await this.audit.log(
        {
          organizationId: created.id,
          actorId: user.userId,
          action: 'organization.created',
          category: 'organization',
          targetType: 'organization',
          targetId: created.id,
          correlationId: user.requestId,
          metadata: { name: created.name, slug: created.slug },
        },
        tx,
      );
      return created;
    });

    return organization;
  }

  async listUsers(orgId: string, user: AuthUser) {
    this.assertOrgAccess(orgId, user);

    return this.prisma.organizationUser.findMany({
      where: { organizationId: orgId },
      include: {
        user: {
          select: {
            id: true,
            email: true,
            firstName: true,
            lastName: true,
            status: true,
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  async assignRole(
    orgId: string,
    userId: string,
    roleId: string,
    user: AuthUser,
  ) {
    this.assertOrgAccess(orgId, user);
    await this.assertMembership(orgId, userId);

    const role = await this.prisma.role.findUnique({ where: { id: roleId } });
    if (!role) throw new NotFoundException('Role not found');

    const isGlobalAdmin = user.roles.includes('SUPER_ADMIN');
    if (role.scope === 'GLOBAL' && !isGlobalAdmin) {
      throw new ForbiddenException('Only global Super Admin can assign global roles');
    }

    const targetOrganizationId = role.scope === 'GLOBAL' ? null : orgId;
    const existing = await this.prisma.userRole.findFirst({
      where: {
        organizationId: targetOrganizationId,
        userId,
        roleId,
      },
      select: { id: true },
    });
    if (existing) {
      throw new BadRequestException('User already has this role');
    }

    await this.prisma.userRole.create({
      data: {
        organizationId: targetOrganizationId,
        userId,
        roleId,
        assignedBy: user.userId,
      },
    });

    await this.audit.log({
      organizationId: orgId,
      actorId: user.userId,
      action: 'role.assigned',
      category: 'role',
      targetType: 'user',
      targetId: userId,
      correlationId: user.requestId,
      metadata: { role: role.name, scope: role.scope },
    });
    await this.rbac.invalidate(userId, orgId);

    return { message: 'Role assigned' };
  }

  async removeRole(
    orgId: string,
    userId: string,
    roleId: string,
    user: AuthUser,
  ) {
    this.assertOrgAccess(orgId, user);

    const role = await this.prisma.role.findUnique({ where: { id: roleId } });
    if (!role) throw new NotFoundException('Role not found');

    if (role.name === 'SUPER_ADMIN') {
      await this.assertNotLastGlobalAdmin(userId);
    }

    await this.prisma.userRole.deleteMany({
      where: {
        userId,
        roleId,
        OR: [{ organizationId: orgId }, { organizationId: null }],
      },
    });

    await this.audit.log({
      organizationId: orgId,
      actorId: user.userId,
      action: 'role.removed',
      category: 'role',
      targetType: 'user',
      targetId: userId,
      correlationId: user.requestId,
      metadata: { role: role.name },
    });
    await this.rbac.invalidate(userId, orgId);

    return { message: 'Role removed' };
  }

  async effectivePermissions(orgId: string, userId: string, user: AuthUser) {
    this.assertOrgAccess(orgId, user);
    await this.assertMembership(orgId, userId);
    return {
      data: {
        userId,
        organizationId: orgId,
        permissions: await this.rbac.getEffectivePermissions(userId, orgId),
      },
    };
  }

  async grantPermission(
    orgId: string,
    userId: string,
    dto: PermissionOverrideDto,
    user: AuthUser,
  ) {
    return this.setPermission(orgId, userId, dto, 'GRANT', user);
  }

  async revokePermission(
    orgId: string,
    userId: string,
    dto: PermissionOverrideDto,
    user: AuthUser,
  ) {
    return this.setPermission(orgId, userId, dto, 'DENY', user);
  }

  private async setPermission(
    orgId: string,
    userId: string,
    dto: PermissionOverrideDto,
    effect: 'GRANT' | 'DENY',
    user: AuthUser,
  ) {
    this.assertOrgAccess(orgId, user);
    await this.assertMembership(orgId, userId);

    const permission = await this.prisma.permission.findUnique({
      where: { key: dto.permissionKey },
    });
    if (!permission) throw new NotFoundException('Permission not found');

    await this.prisma.userPermission.upsert({
      where: {
        organizationId_userId_permissionId: {
          organizationId: orgId,
          userId,
          permissionId: permission.id,
        },
      },
      create: {
        organizationId: orgId,
        userId,
        permissionId: permission.id,
        effect,
        grantedBy: user.userId,
        reason: dto.reason,
      },
      update: {
        effect,
        grantedBy: user.userId,
        reason: dto.reason,
      },
    });

    await this.audit.log({
      organizationId: orgId,
      actorId: user.userId,
      action: effect === 'GRANT' ? 'permission.granted' : 'permission.revoked',
      category: 'permission',
      targetType: 'user',
      targetId: userId,
      correlationId: user.requestId,
      metadata: { permissionKey: permission.key, reason: dto.reason },
    });
    await this.rbac.invalidate(userId, orgId);

    return { message: `Permission ${effect === 'GRANT' ? 'granted' : 'revoked'}` };
  }

  async roles() {
    return this.prisma.role.findMany({
      include: {
        permissions: { include: { permission: true } },
      },
      orderBy: { name: 'asc' },
    });
  }

  async permissions() {
    return this.prisma.permission.findMany({ orderBy: { key: 'asc' } });
  }

  private assertOrgAccess(orgId: string, user: AuthUser): void {
    if (user.roles.includes('SUPER_ADMIN')) return;
    if (user.organizationId !== orgId) {
      throw new ForbiddenException({
        code: 'ORGANIZATION_ACCESS_DENIED',
        message: 'Cannot manage a different organization',
      });
    }
  }

  private async assertMembership(orgId: string, userId: string): Promise<void> {
    const membership = await this.prisma.organizationUser.findFirst({
      where: { organizationId: orgId, userId, status: 'ACTIVE' },
      select: { id: true },
    });
    if (!membership) {
      throw new BadRequestException('User is not an active member of the organization');
    }
  }

  private async assertNotLastGlobalAdmin(userId: string): Promise<void> {
    const globalAdmins = await this.prisma.userRole.count({
      where: {
        organizationId: null,
        role: { name: 'SUPER_ADMIN' },
        user: { status: 'ACTIVE' },
      },
    });

    if (globalAdmins <= 1) {
      const target = await this.prisma.userRole.findFirst({
        where: {
          organizationId: null,
          userId,
          role: { name: 'SUPER_ADMIN' },
        },
      });
      if (target) {
        throw new BadRequestException('Cannot remove the last global Super Admin');
      }
    }
  }
}
