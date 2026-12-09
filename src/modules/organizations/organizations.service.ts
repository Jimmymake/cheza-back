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
  TELEMARKETING_PARENT,
  TELEMARKETING_TEAMS,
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
      // The telemarketing teams sit under Telemarketers.
      departments.push(
        ...(await tx.department.createManyAndReturn({
          data: TELEMARKETING_TEAMS.map((name) => ({
            organizationId: created.id,
            name,
            parentId: departments.find(
              (department) => department.name === TELEMARKETING_PARENT,
            )?.id,
          })),
          select: { id: true, name: true },
        })),
      );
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

  /**
   * Everyone in the organization, each with their roles and any permissions
   * granted to or taken from them personally.
   */
  async listUsers(orgId: string, user: AuthUser) {
    this.assertOrgAccess(orgId, user);

    const members = await this.prisma.organizationUser.findMany({
      where: { organizationId: orgId },
      include: {
        user: {
          select: {
            id: true,
            email: true,
            firstName: true,
            lastName: true,
            status: true,
            lastLoginAt: true,
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    const userIds = members.map((member) => member.userId);
    const inThisOrg = {
      userId: { in: userIds },
      OR: [{ organizationId: orgId }, { organizationId: null }],
    };
    const [assignments, overrides] = await Promise.all([
      this.prisma.userRole.findMany({
        where: inThisOrg,
        select: { userId: true, role: { select: { id: true, name: true } } },
      }),
      this.prisma.userPermission.findMany({
        where: inThisOrg,
        select: {
          userId: true,
          effect: true,
          permission: { select: { key: true } },
        },
      }),
    ]);

    return members.map((member) => ({
      ...member,
      roles: assignments
        .filter((item) => item.userId === member.userId)
        .map((item) => item.role)
        .sort((a, b) => a.name.localeCompare(b.name)),
      overrides: overrides
        .filter((item) => item.userId === member.userId)
        .map((item) => ({
          permissionKey: item.permission.key,
          effect: item.effect,
        }))
        .sort((a, b) => a.permissionKey.localeCompare(b.permissionKey)),
    }));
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
      throw new ForbiddenException(
        'Only global Super Admin can assign global roles',
      );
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

    return {
      message: `Permission ${effect === 'GRANT' ? 'granted' : 'revoked'}`,
    };
  }

  /** Gives a permission to everyone holding a role. Super Admin only. */
  async addRolePermission(
    roleId: string,
    permissionKey: string,
    user: AuthUser,
  ) {
    return this.setRolePermission(roleId, permissionKey, true, user);
  }

  /** Takes a permission away from everyone holding a role. Super Admin only. */
  async removeRolePermission(
    roleId: string,
    permissionKey: string,
    user: AuthUser,
  ) {
    return this.setRolePermission(roleId, permissionKey, false, user);
  }

  private async setRolePermission(
    roleId: string,
    permissionKey: string,
    granted: boolean,
    user: AuthUser,
  ) {
    // Roles are shared by every organization, so only a Super Admin edits them.
    if (!user.roles.includes('SUPER_ADMIN')) {
      throw new ForbiddenException({
        code: 'SUPER_ADMIN_ONLY',
        message: 'Only a Super Admin can change what a role is allowed to do',
      });
    }

    const [role, permission] = await Promise.all([
      this.prisma.role.findUnique({ where: { id: roleId } }),
      this.prisma.permission.findUnique({ where: { key: permissionKey } }),
    ]);
    if (!role) throw new NotFoundException('Role not found');
    if (!permission) throw new NotFoundException('Permission not found');
    if (role.name === 'SUPER_ADMIN') {
      throw new BadRequestException({
        code: 'ROLE_NOT_EDITABLE',
        message: 'Super Admin always has every permission',
      });
    }

    const key = {
      roleId_permissionId: { roleId, permissionId: permission.id },
    };
    const existing = await this.prisma.rolePermission.findUnique({
      where: key,
    });
    if (granted === Boolean(existing)) {
      return {
        message: granted
          ? 'Role already has this permission'
          : 'Role does not have this permission',
      };
    }

    if (granted) {
      await this.prisma.rolePermission.create({
        data: { roleId, permissionId: permission.id },
      });
    } else {
      await this.prisma.rolePermission.delete({ where: key });
    }

    await this.audit.log({
      organizationId: user.organizationId,
      actorId: user.userId,
      action: granted ? 'role.permission.added' : 'role.permission.removed',
      category: 'role',
      targetType: 'role',
      targetId: roleId,
      correlationId: user.requestId,
      metadata: { role: role.name, permissionKey },
    });
    await this.invalidateRole(roleId);

    return {
      message: granted
        ? 'Permission added to role'
        : 'Permission removed from role',
    };
  }

  /** Drops the cached permissions of everyone who holds the role. */
  private async invalidateRole(roleId: string): Promise<void> {
    const holders = await this.prisma.userRole.findMany({
      where: { roleId },
      select: { userId: true, organizationId: true },
    });
    for (const holder of holders) {
      const organizationIds = holder.organizationId
        ? [holder.organizationId]
        : (
            await this.prisma.organizationUser.findMany({
              where: { userId: holder.userId },
              select: { organizationId: true },
            })
          ).map((membership) => membership.organizationId);
      for (const organizationId of organizationIds) {
        await this.rbac.invalidate(holder.userId, organizationId);
      }
    }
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
      throw new BadRequestException(
        'User is not an active member of the organization',
      );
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
        throw new BadRequestException(
          'Cannot remove the last global Super Admin',
        );
      }
    }
  }
}
