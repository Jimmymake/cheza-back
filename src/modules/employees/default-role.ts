import { Prisma } from '@prisma/client';
import { defaultRoleFor } from './default-departments';

/**
 * Makes sure an employee's login holds the role that goes with where they
 * work (see `defaultRoleFor`). It only ever adds a role; roles a Super Admin
 * gave by hand, or ones from a previous department, are left alone.
 * Returns the role name when one was added.
 */
export async function ensureDefaultRole(
  tx: Prisma.TransactionClient,
  input: {
    organizationId: string;
    userId: string | null;
    departmentName?: string | null;
    designationName?: string | null;
    assignedBy: string;
  },
): Promise<string | null> {
  const roleName = defaultRoleFor(input.departmentName, input.designationName);
  if (!input.userId || !roleName) return null;

  const role = await tx.role.findUnique({
    where: { name: roleName },
    select: { id: true },
  });
  if (!role) return null;

  const where = {
    organizationId: input.organizationId,
    userId: input.userId,
    roleId: role.id,
  };
  if (await tx.userRole.findFirst({ where, select: { id: true } })) return null;

  await tx.userRole.create({ data: { ...where, assignedBy: input.assignedBy } });
  return roleName;
}
