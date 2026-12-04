/**
 * Departments are fixed: every organization has exactly these, created with
 * the organization (and by the seed). There is no API to add or remove one.
 */
export const DEFAULT_DEPARTMENTS = [
  'Finance',
  'Support',
  'Tech',
  'Telemarketers',
] as const;

/**
 * Designations every organization starts with. Unlike departments, more can
 * be added from the Designations page. Each is tied to a department, so an
 * employee given the designation is placed there automatically.
 */
export const DEFAULT_DESIGNATIONS: ReadonlyArray<{
  name: string;
  department: (typeof DEFAULT_DEPARTMENTS)[number];
  description: string;
}> = [
  {
    name: 'Lead Telemarketer',
    department: 'Telemarketers',
    description: 'Head of the Telemarketers department',
  },
  {
    name: 'Telemarketer',
    department: 'Telemarketers',
    description: 'Works leads and calls',
  },
  {
    name: 'Accountant',
    department: 'Finance',
    description: 'Keeps the books and handles payroll',
  },
  {
    name: 'Support Agent',
    department: 'Support',
    description: 'Handles customer support tickets',
  },
];

/**
 * The role a new employee's login starts with, taken from where they work.
 *
 * Both lists are empty on purpose: a new login gets no role and no
 * permissions, and sees nothing until a Super Admin gives it a role or
 * permissions on the Users & roles page. Add an entry here (lower-case name
 * -> role) to bring back an automatic role for a department or designation.
 */
const DEPARTMENT_ROLES: Record<string, string> = {};

const DESIGNATION_ROLES: Record<string, string> = {};

export function defaultRoleFor(
  departmentName?: string | null,
  designationName?: string | null,
): string | null {
  return (
    DESIGNATION_ROLES[designationName?.trim().toLowerCase() ?? ''] ??
    DEPARTMENT_ROLES[departmentName?.trim().toLowerCase() ?? ''] ??
    null
  );
}
