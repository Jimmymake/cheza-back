import {
  MembershipStatus,
  PrismaClient,
  RoleScope,
  UserStatus,
} from '@prisma/client';
import * as argon2 from 'argon2';
import {
  DEFAULT_DEPARTMENTS,
  DEFAULT_DESIGNATIONS,
  TELEMARKETING_PARENT,
  TELEMARKETING_TEAMS,
  defaultRoleFor,
} from '../src/modules/employees/default-departments';

const prisma = new PrismaClient();

// Permissions that no longer exist; the seed removes them from the database.
const retiredPermissions = ['department:manage'];

const permissionCatalog: Array<[string, string]> = [
  ['employee:read', 'View employees'],
  ['employee:read:all', 'View all employees'],
  ['employee:create', 'Create employees'],
  ['employee:update', 'Update employees'],
  ['employee:delete', 'Delete employees'],
  ['employee:export', 'Export employees'],
  ['department:read', 'View departments'],
  ['branch:read', 'View branches'],
  ['shift:read', 'View shifts'],
  ['holiday:read', 'View holidays'],
  ['designation:read', 'View designations'],
  ['designation:manage', 'Manage designations'],
  ['employee_document:read', 'View employee documents'],
  ['employee_document:upload', 'Upload employee documents'],
  ['employee_document:delete', 'Delete employee documents'],
  ['leave:read', 'View leave requests'],
  ['leave:create', 'Create leave requests'],
  ['leave:approve', 'Approve leave requests'],
  ['attendance:read', 'View the attendance register for your own department'],
  ['attendance:read:all', "View every department's attendance"],
  ['attendance:manage', 'Correct the attendance register and set shifts'],
  [
    'attendance:anywhere',
    'Check in and out from anywhere, not only from the office',
  ],
  ['organization:read', 'View organizations'],
  ['organization:manage', 'Manage organizations'],
  ['organization_member:read', 'View organization members'],
  ['organization_member:manage', 'Manage organization members'],
  ['auth:report:read', 'View login/security analytics'],
  [
    'auth:two_step',
    'Sign in with a code sent by email (two-step verification)',
  ],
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
  ['lead:delete:all', 'Delete many leads at once, or all of them'],
  ['lead:assign', 'Assign leads'],
  ['lead:read:all', "View every telemarketer's leads"],
  ['call:read', 'View calls'],
  ['call:create', 'Record calls'],
  ['call:read:all', "View every telemarketer's calls"],
  ['campaign:read', 'View campaigns'],
  ['campaign:manage', 'Manage campaigns'],
  ['call_script:read', 'View the call script'],
  ['referral:read', 'Have a ChezaScore sign-up link and see its results'],
  ['referral:read:all', "View everyone's sign-up links and results"],
  ['referral:multiple', 'Have more than one ChezaScore sign-up link'],
  ['referral:manage', "Add and remove telemarketers' sign-up links"],
  ['telemarketing:report:read', 'View telemarketer performance'],
  ['player:read', 'Look up players on the ChezaScore platform'],
  ['ticket:read', 'View tickets'],
  ['ticket:read:all', 'View every ticket, not only your own'],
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
  [
    'FINANCE',
    RoleScope.ORGANIZATION,
    'Finance and payroll within an organization',
  ],
  [
    'TELEMARKETER',
    RoleScope.ORGANIZATION,
    'Own leads and calls within an organization',
  ],
  [
    'TELEMARKETER_LEAD',
    RoleScope.ORGANIZATION,
    'Head of telemarketers: oversees the whole team within an organization',
  ],
  [
    'SUPPORT',
    RoleScope.ORGANIZATION,
    'Tickets and support within an organization',
  ],
  [
    'TECH',
    RoleScope.ORGANIZATION,
    'Devices, assets, and security within an organization',
  ],
];

// What Telemarketers, their lead, Support and Tech all start with. None of
// them sees the employee directory, the departments or the designations; a
// Super Admin can still grant any of those to one user.
const sharedOrgPermissions = ['audit:read', 'analytics:read'];

const rolePermissions: Record<string, string[]> = {
  SUPER_ADMIN: permissionCatalog.map(([key]) => key),
  // Finance sees only finance data by default. Anything else (employees,
  // departments, analytics) must be granted to the user by a Super Admin.
  // `audit:read` is kept because for this role it only returns finance,
  // salary and payroll entries.
  FINANCE: [
    'audit:read',
    'salary:read',
    'salary:manage',
    'payroll:read',
    'payroll:run',
    'finance:report:read',
    'finance:report:export',
    // The operations review: how the telemarketers are doing.
    'telemarketing:report:read',
    'referral:read:all',
    // Reads everyone's attendance; marking it is the supervisors' job.
    'attendance:read',
    'attendance:read:all',
    // Sees every ticket, but resolving them is for Tech, Support and Super Admin.
    'ticket:read',
    'ticket:read:all',
  ],
  // A telemarketer works the numbers handed to them and reports each call.
  // Adding numbers is the Lead Telemarketer's job.
  TELEMARKETER: [
    ...sharedOrgPermissions,
    'lead:read',
    'lead:update',
    'call:read',
    'call:create',
    'campaign:read',
    'call_script:read',
    'referral:read',
    'player:read',
    // Raise a ticket for a player and follow it; they see only their own.
    'ticket:read',
    'ticket:create',
    'ticket_comment:create',
  ],
  // The Lead Telemarketer is the telemarketers' admin: everything a
  // telemarketer can do, plus seeing the whole team's work, handing out and
  // removing leads, running campaigns, and reading the team reports.
  // Super Admin has all of this too, so can oversee the same things.
  TELEMARKETER_LEAD: [
    ...sharedOrgPermissions,
    'lead:read',
    'lead:read:all',
    'lead:create',
    'lead:update',
    'lead:delete',
    'lead:assign',
    'call:read',
    'call:read:all',
    'call:create',
    'campaign:read',
    'campaign:manage',
    'telemarketing:report:read',
    // Marks the morning register for the Telemarketers department.
    'attendance:read',
    'attendance:manage',
    'call_script:read',
    'referral:read',
    'referral:read:all',
    // Hands sign-up links out: telemarketers no longer add their own.
    'referral:manage',
    'player:read',
    // Raises tickets and sees everyone's, to follow the team's issues.
    'ticket:read',
    'ticket:read:all',
    'ticket:create',
    'ticket_comment:create',
  ],
  SUPPORT: [
    ...sharedOrgPermissions,
    'ticket:read',
    'ticket:read:all',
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
    // Sees every ticket telemarketers and Support raise, and resolves them.
    'ticket:read',
    'ticket:read:all',
    'ticket:update',
    'ticket:close',
    'ticket_comment:create',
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

  await prisma.permission.deleteMany({
    where: { key: { in: retiredPermissions } },
  });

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

    // These lists are only a starting point. Once a role has permissions, a
    // Super Admin manages them on the Users & roles page, and seeding again
    // must not undo that. Super Admin itself always gets the full catalog.
    const alreadySet = await prisma.rolePermission.count({ where: { roleId } });
    if (alreadySet > 0 && roleName !== 'SUPER_ADMIN') continue;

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
  const organizationName =
    process.env.DEFAULT_ORGANIZATION_NAME ?? 'ChezaScore';

  const organization = await prisma.organization.upsert({
    where: { slug },
    update: { name: organizationName },
    create: { name: organizationName, slug },
  });

  const email = process.env.SUPER_ADMIN_EMAIL ?? 'admin@cheza.local';
  const password = process.env.SUPER_ADMIN_PASSWORD ?? 'ChangeMe123!';

  let user = await prisma.user.findUnique({ where: { email } });

  if (user && !(await argon2.verify(user.passwordHash, password))) {
    user = await prisma.user.update({
      where: { id: user.id },
      data: {
        passwordHash: await argon2.hash(password),
        status: UserStatus.ACTIVE,
      },
    });
  }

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

  // Every organization gets the fixed departments. A department that already
  // exists under a different spelling ("FINANCE") is renamed, not duplicated.
  for (const org of await prisma.organization.findMany({
    select: { id: true },
  })) {
    for (const name of DEFAULT_DEPARTMENTS) {
      const existing = await prisma.department.findFirst({
        where: {
          organizationId: org.id,
          name: { equals: name, mode: 'insensitive' },
        },
      });
      if (existing) {
        await prisma.department.update({
          where: { id: existing.id },
          data: { name, isActive: true },
        });
      } else {
        await prisma.department.create({
          data: { organizationId: org.id, name },
        });
      }
    }

    // The telemarketing teams are sub-departments of Telemarketers.
    const telemarketing = await prisma.department.findFirstOrThrow({
      where: { organizationId: org.id, name: TELEMARKETING_PARENT },
    });
    for (const name of TELEMARKETING_TEAMS) {
      const existing = await prisma.department.findFirst({
        where: {
          organizationId: org.id,
          name: { equals: name, mode: 'insensitive' },
        },
      });
      if (existing) {
        await prisma.department.update({
          where: { id: existing.id },
          data: { name, isActive: true, parentId: telemarketing.id },
        });
      } else {
        await prisma.department.create({
          data: { organizationId: org.id, name, parentId: telemarketing.id },
        });
      }
    }

    // Default designations, each tied to its department. An existing one keeps
    // whatever was edited by hand; only a missing department link is filled in.
    for (const item of DEFAULT_DESIGNATIONS) {
      const department = await prisma.department.findFirstOrThrow({
        where: { organizationId: org.id, name: item.department },
      });
      const existing = await prisma.designation.findFirst({
        where: {
          organizationId: org.id,
          name: { equals: item.name, mode: 'insensitive' },
        },
      });
      if (!existing) {
        await prisma.designation.create({
          data: {
            organizationId: org.id,
            name: item.name,
            description: item.description,
            departmentId: department.id,
          },
        });
      } else if (!existing.departmentId) {
        await prisma.designation.update({
          where: { id: existing.id },
          data: { departmentId: department.id },
        });
        // Holders follow their designation into its department.
        await prisma.employee.updateMany({
          where: { organizationId: org.id, designationId: existing.id },
          data: { departmentId: department.id },
        });
        const roleName = defaultRoleFor(department.name, existing.name);
        const roleId = roleName ? roleMap.get(roleName) : undefined;
        const holders = await prisma.employee.findMany({
          where: {
            organizationId: org.id,
            designationId: existing.id,
            userId: { not: null },
          },
          select: { userId: true },
        });
        for (const holder of holders) {
          if (!roleId || !holder.userId) continue;
          const where = {
            organizationId: org.id,
            userId: holder.userId,
            roleId,
          };
          if (!(await prisma.userRole.findFirst({ where }))) {
            await prisma.userRole.create({ data: where });
          }
        }
      }
    }
  }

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
