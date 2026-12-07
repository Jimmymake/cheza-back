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
  {
    name: 'Tech Support',
    department: 'Tech',
    description: 'Solves the tickets Support and telemarketers raise',
  },
];

/**
 * The role a new employee's login starts with, taken from where they work, so
 * they see their pages the first time they sign in. The role brings its
 * permissions with it; a Super Admin can still change either on the Users &
 * roles page. Names are lower-case.
 */
const DEPARTMENT_ROLES: Record<string, string> = {
  finance: 'FINANCE',
  support: 'SUPPORT',
  tech: 'TECH',
  telemarketers: 'TELEMARKETER',
};

/** A designation wins over its department. A lead hands numbers out, so is not also a telemarketer. */
const DESIGNATION_ROLES: Record<string, string> = {
  'lead telemarketer': 'TELEMARKETER_LEAD',
};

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
