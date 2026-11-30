import {
  MembershipStatus,
  PrismaClient,
  RoleScope,
  UserStatus,
} from '@prisma/client';
import * as argon2 from 'argon2';

const prisma = new PrismaClient();

const permissionCatalog: Array<[string, string]> = [
  ['employee:read', 'View employees'],
  ['employee:read:all', 'View all employees'],
  ['employee:create', 'Create employees'],
  ['employee:update', 'Update employees'],
  ['employee:delete', 'Delete employees'],
  ['employee:export', 'Export employees'],
  ['department:read', 'View departments'],
  ['department:manage', 'Manage departments'],
  ['employee_document:read', 'View employee documents'],
  ['employee_document:upload', 'Upload employee documents'],
  ['employee_document:delete', 'Delete employee documents'],
  ['leave:read', 'View leave requests'],
  ['leave:create', 'Create leave requests'],
  ['leave:approve', 'Approve leave requests'],
  ['attendance:read', 'View attendance'],
  ['attendance:manage', 'Manage attendance'],
  ['organization:read', 'View organizations'],
  ['organization:manage', 'Manage organizations'],
  ['organization_member:read', 'View organization members'],
  ['organization_member:manage', 'Manage organization members'],
  ['auth:report:read', 'View login/security analytics'],
  ['salary:read', 'View salaries'],
  ['salary:manage', 'Manage salaries'],
  ['payroll:read', 'View payroll runs'],
  ['payroll:run', 'Run payroll'],
  ['finance:report:read', 'View finance reports'],
  ['finance:report:export', 'Export finance reports'],
  ['lead:read', 'View leads'],
  ['lead:create', 'Create leads'],
  ['lead:update', 'Update leads'],
  ['lead:delete', 'Delete leads'],
  ['lead:assign', 'Assign leads'],
  ['call:read', 'View calls'],
  ['call:create', 'Record calls'],
  ['campaign:read', 'View campaigns'],
  ['campaign:manage', 'Manage campaigns'],
  ['telemarketing:report:read', 'View telemarketing reports'],
  ['ticket:read', 'View tickets'],
  ['ticket:create', 'Create tickets'],
  ['ticket:update', 'Update tickets'],
  ['ticket:assign', 'Assign tickets'],
  ['ticket:close', 'Close tickets'],
  ['ticket_comment:create', 'Comment on tickets'],
  ['support:report:read', 'View support reports'],
  ['device:read', 'View devices'],
  ['device:manage', 'Manage devices'],
  ['asset:read', 'View assets'],
  ['asset:manage', 'Manage assets'],
  ['tech:report:read', 'View tech reports'],
  ['security:event:read', 'View security events'],
  ['user:read', 'View users'],
  ['user:create', 'Create users'],
  ['user:update', 'Update users'],
  ['user:status', 'Change user status'],
  ['role:assign', 'Assign roles'],
  ['permission:grant', 'Grant permissions'],
  ['permission:revoke', 'Revoke permissions'],
  ['audit:read', 'View scoped audit logs'],
  ['audit:read:all', 'View all audit logs'],
  ['audit:export', 'Export audit logs'],
  ['analytics:read', 'View scoped analytics'],
  ['analytics:read:all', 'View all analytics'],
];

const roles: Array<[string, RoleScope, string]> = [
  ['SUPER_ADMIN', RoleScope.GLOBAL, 'Full system control across organizations'],
  ['FINANCE', RoleScope.ORGANIZATION, 'Finance and payroll within an organization'],
  ['TELEMARKETER', RoleScope.ORGANIZATION, 'Leads and calls within an organization'],
  ['SUPPORT', RoleScope.ORGANIZATION, 'Tickets and support within an organization'],
  ['TECH', RoleScope.ORGANIZATION, 'Devices, assets, and security within an organization'],
];

const sharedOrgPermissions = [
  'employee:read',
  'department:read',
  'audit:read',
  'analytics:read',
];

const rolePermissions: Record<string, string[]> = {
  SUPER_ADMIN: permissionCatalog.map(([key]) => key),
  FINANCE: [
    ...sharedOrgPermissions,
    'salary:read',
    'salary:manage',
    'payroll:read',
    'payroll:run',
    'finance:report:read',
    'finance:report:export',
  ],
  TELEMARKETER: [
    ...sharedOrgPermissions,
    'lead:read',
    'lead:create',
    'lead:update',
    'lead:delete',
    'lead:assign',
    'call:read',
    'call:create',
    'campaign:read',
    'campaign:manage',
    'telemarketing:report:read',
  ],
  SUPPORT: [
    ...sharedOrgPermissions,
    'ticket:read',
    'ticket:create',
    'ticket:update',
    'ticket:assign',
    'ticket:close',
    'ticket_comment:create',
    'support:report:read',
  ],
  TECH: [
    ...sharedOrgPermissions,
    'device:read',
    'device:manage',
    'asset:read',
    'asset:manage',
    'tech:report:read',
    'security:event:read',
    'auth:report:read',
  ],
};

function categoryOf(key: string): string {
  return key.split(':')[0];
}

async function main() {
  const permissionMap = new Map<string, string>();

  for (const [key, description] of permissionCatalog) {
    const record = await prisma.permission.upsert({
      where: { key },
      update: { category: categoryOf(key), description },
      create: { key, category: categoryOf(key), description },
    });
    permissionMap.set(key, record.id);
  }

  const roleMap = new Map<string, string>();

  for (const [name, scope, description] of roles) {
    const record = await prisma.role.upsert({
      where: { name },
      update: { scope, description, isSystem: true },
      create: { name, scope, description, isSystem: true },
    });
    roleMap.set(name, record.id);
  }

  for (const [roleName, keys] of Object.entries(rolePermissions)) {
    const roleId = roleMap.get(roleName);
    if (!roleId) continue;

    await prisma.rolePermission.deleteMany({ where: { roleId } });
    await prisma.rolePermission.createMany({
      data: keys
        .filter((key) => permissionMap.has(key))
        .map((key) => ({
          roleId,
          permissionId: permissionMap.get(key)!,
        })),
    });
  }

  const slug = process.env.DEFAULT_ORGANIZATION_SLUG ?? 'cheza';
  const organizationName = process.env.DEFAULT_ORGANIZATION_NAME ?? 'Cheza';

  const organization = await prisma.organization.upsert({
    where: { slug },
    update: { name: organizationName },
    create: { name: organizationName, slug },
  });

  const email = process.env.SUPER_ADMIN_EMAIL ?? 'admin@cheza.local';
  const password = process.env.SUPER_ADMIN_PASSWORD ?? 'ChangeMe123!';

  let user = await prisma.user.findUnique({ where: { email } });

  if (!user) {
    user = await prisma.user.create({
      data: {
        email,
        passwordHash: await argon2.hash(password),
        firstName: process.env.SUPER_ADMIN_FIRST_NAME ?? 'System',
        lastName: process.env.SUPER_ADMIN_LAST_NAME ?? 'Administrator',
        status: UserStatus.ACTIVE,
      },
    });
  }

  await prisma.organizationUser.upsert({
    where: {
      organizationId_userId: {
        organizationId: organization.id,
        userId: user.id,
      },
    },
    update: { status: MembershipStatus.ACTIVE, isDefault: true },
    create: {
      organizationId: organization.id,
      userId: user.id,
      status: MembershipStatus.ACTIVE,
      isDefault: true,
    },
  });

  const superAdminRoleId = roleMap.get('SUPER_ADMIN')!;
  const existingGlobalAdmin = await prisma.userRole.findFirst({
    where: {
      organizationId: null,
      userId: user.id,
      roleId: superAdminRoleId,
    },
  });

  if (!existingGlobalAdmin) {
    await prisma.userRole.create({
      data: {
        organizationId: null,
        userId: user.id,
        roleId: superAdminRoleId,
      },
    });
  }

  console.log('Seed complete');
  console.log({ organization: organization.slug, superAdmin: email });
}

main()
  .catch((error) => {
    console.error(error);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
