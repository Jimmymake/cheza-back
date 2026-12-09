# 04 — RBAC and Permissions

## Goal

Define who can do what, and allow Super Admin to grant or revoke permissions without changing code.

## Roles

| Role | Scope | Intended access |
|---|---|---|
| `SUPER_ADMIN` | Global | Full system control across all organizations |
| `FINANCE` | Organization | Finance data within the active organization |
| `TELEMARKETER` | Shared read set + their own work: read/update the leads assigned to them (adding numbers is the lead's job, so no `lead:create`), read/record calls, read campaigns, and `player:read` (look up players on the ChezaScore platform) |
| `TELEMARKETER_LEAD` | The head (admin) of the telemarketers. Everything `TELEMARKETER` has, plus oversight of the whole team: `lead:create` (upload numbers), `lead:read:all`, `call:read:all`, `lead:assign`, `lead:delete`, `campaign:manage`, `telemarketing:report:read`. Super Admin has the same oversight. Matches the default "Lead Telemarketer" designation in the Telemarketers department |
| `SUPPORT` | Organization | Tickets and support reports within the active organization |
| `TECH` | Organization | Devices, assets, technical operations within the active organization |

Roles are labels with default permissions. They are not separate applications.

### Default permissions per role

A role only gets the data of its own area. Everything else is a per-user grant by Super Admin.

| Role | Default permissions |
|---|---|
| `SUPER_ADMIN` | Every permission, in every organization |
| `FINANCE` | `salary:*`, `payroll:*`, `finance:report:*`, and `audit:read` (which returns only finance, salary, and payroll entries for this role) |
| `TELEMARKETER`, `TELEMARKETER_LEAD` | Shared read set + leads, calls, campaigns, and `player:read` (look up players on the ChezaScore platform); the lead also gets the team oversight permissions |
| `SUPPORT` | Shared read set + tickets |
| `TECH` | Shared read set + devices, assets, security events, login reports |

The shared read set is `audit:read` and `analytics:read`. No organization role gets `employee:read`, `department:read`, or `designation:read`: only Super Admin sees the employee directory, the departments, and the designations, unless Super Admin grants one of them to a user. `designation:manage` is Super Admin only by default.

`FINANCE` does **not** get the shared read set. A Finance user cannot open the employee list, departments, or the analytics overview unless Super Admin grants `employee:read`, `department:read`, or `analytics:read` to that user. Finance screens show only the employee fields needed to pay someone: number, name, job title, status, and department. Contact details stay behind `employee:read`.

All finance data is limited to the active organization from the JWT. There is no cross-organization finance permission.

The source of truth for these defaults is `prisma/seed.ts`. Running the seed replaces each role's permission set, so changes take effect for existing users on the next seed (cached permissions expire within 5 minutes).

## Permission key format

```text
resource:action
resource:subresource:action
```

Examples:

```text
employee:read
employee:create
employee:update
employee:delete
employee:export
salary:read
payroll:run
ticket:assign
lead:manage
permission:grant
audit:read
```

## Permission catalog — initial

### Employee

```text
employee:read
employee:read:all
employee:create
employee:update
employee:delete
employee:export
department:read
designation:read
designation:manage
employee_document:read
employee_document:upload
employee_document:delete
leave:read
leave:create
leave:approve
attendance:read
attendance:manage
attendance:anywhere
```

### Organizations and security reporting

```text
organization:read
organization:manage
organization_member:read
organization_member:manage
auth:report:read
auth:two_step
```

### Finance

```text
salary:read
salary:manage
payroll:read
payroll:run
finance:report:read
finance:report:export
```

### Telemarketer

```text
lead:read
lead:create
lead:update
lead:delete
lead:assign
lead:read:all
call:read
call:create
call:read:all
campaign:read
campaign:manage
telemarketing:report:read
player:read
```

### Support

```text
ticket:read
ticket:create
ticket:update
ticket:assign
ticket:close
ticket_comment:create
support:report:read
```

### Tech

```text
device:read
device:manage
asset:read
asset:manage
tech:report:read
security:event:read
```

### Admin and audit

```text
user:read
user:create
user:update
user:status
role:assign
permission:grant
permission:revoke
audit:read
audit:read:all
audit:export
analytics:read
analytics:read:all
```

`audit:read:all` and `analytics:read:all` are internal capabilities used by global SUPER_ADMIN only. They are not granted to organization-scoped roles by default.

## Effective permission rules

```text
If user has global SUPER_ADMIN:
  effective permissions = ALL across organizations
  every cross-organization action is audited

For organization-scoped users, resolve per active organization:
  effective = union(role permissions for organization)
              + direct GRANT user_permissions for organization
              - direct DENY user_permissions for organization

DENY wins over role and GRANT.
A user with no ACTIVE membership in the token organization gets no access.
```

Direct DENY allows Super Admin to restrict a specific user without changing their role.

## Constraints

- `user_roles` supports multiple roles; v1 should assign one primary role per organization.
- Global SUPER_ADMIN can assign global roles and organization-scoped roles.
- Only Super Admin can grant/revoke permissions.
- Organization-scoped permissions apply only within their organization.
- A Super Admin cannot remove their own last global SUPER_ADMIN role.
- At least one active global Super Admin must always exist.
- SUPER_ADMIN bypasses normal permission DENY rules; all such actions are audited.
- Every role/permission change is audited with organization id.

## Admin endpoints

| Method | Endpoint | Description |
|---|---|---|
| GET | `/api/v1/admin/organizations` | List organizations |
| POST | `/api/v1/admin/organizations` | Create organization |
| GET | `/api/v1/admin/organizations/:orgId/users` | List users in organization |
| GET | `/api/v1/admin/organizations/:orgId/users/:id` | User details in organization |
| POST | `/api/v1/admin/organizations/:orgId/users/:id/roles` | Assign org-scoped role |
| DELETE | `/api/v1/admin/organizations/:orgId/users/:id/roles/:roleId` | Remove org-scoped role |
| GET | `/api/v1/admin/organizations/:orgId/users/:id/permissions` | Effective permissions in organization |
| POST | `/api/v1/admin/organizations/:orgId/users/:id/permissions/grant` | Grant org-scoped permission |
| POST | `/api/v1/admin/organizations/:orgId/users/:id/permissions/revoke` | Revoke org-scoped permission |
| GET | `/api/v1/admin/permissions` | Permission catalog |
| GET | `/api/v1/admin/roles` | Role list including scope |

Example grant:

```json
{
  "permissionKey": "salary:read",
  "reason": "Finance analyst needs salary visibility"
}
```

Example revoke:

```json
{
  "permissionKey": "employee:export",
  "reason": "Temporary export access ended"
}
```

## Permission guard

Every protected controller uses a decorator:

```ts
@RequirePermissions('employee:read')
```

The guard:

```text
1. Read JWT user id, orgId, and permVer
2. Confirm ACTIVE membership in that organization
3. Load effective permissions for (user, orgId) from Redis cache
4. On cache miss, resolve from PostgreSQL and cache
5. Compare permVer with token permVer
6. Allow or deny
7. Audit critical denials
```

The same policy service is used by WebSocket subscription handlers.

## Cache invalidation

On any role or permission change in an organization:

```text
1. Update database in a transaction with organization_id
2. Increment user permission version
3. Delete auth:user:perms:<userId>:<orgId>
4. Delete auth:user:permver:<userId>:<orgId>
5. Write audit_logs row with organization_id
6. Write outbox event permission.changed with organizationId
7. Publish Kafka event
```

## Seed data

Seed must create:

- The first organization from environment variables
- The five roles with correct scope: SUPER_ADMIN global, others organization-scoped
- The permission catalog including `auth:report:read`
- Default role-permission mappings
- First global Super Admin from environment variables

Seeding must be idempotent.

## Suggested role defaults

| Permission | SUPER_ADMIN | FINANCE | TELEMARKETER | SUPPORT | TECH |
|---|---:|---:|---:|---:|---:|
| `employee:read` | yes | no (grant per user) | no (grant per user) | no (grant per user) | no (grant per user) |
| `department:read` | yes | no (grant per user) | no (grant per user) | no (grant per user) | no (grant per user) |
| `designation:read` | yes | no (grant per user) | no (grant per user) | no (grant per user) | no (grant per user) |
| `employee:create` | yes | no | no | no | no |
| `salary:read` | yes | yes | no | no | no |
| `lead:read` | yes | no | yes | no | no |
| `player:read` | yes | no | yes | no | no |
| `ticket:read` | yes | no | no | yes | no |
| `device:read` | yes | no | no | no | yes |
| `audit:read` | yes | scoped | scoped | scoped | scoped |
| `permission:grant` | yes | no | no | no | no |

## Everything is assigned by a Super Admin

- A new employee's login starts with **the role of where they work**, so they see their pages the first time they sign in: Finance → `FINANCE`, Support → `SUPPORT`, Tech → `TECH`, Telemarketers → `TELEMARKETER`, and the Lead Telemarketer designation → `TELEMARKETER_LEAD` (`DEPARTMENT_ROLES` / `DESIGNATION_ROLES` in `src/modules/employees/default-departments.ts`). The role brings its permissions; a Super Admin can change either on the Users & roles page. Only a login with no department still sees the "waiting for access" message. Migration `20261207120000_default_roles_and_permissions` gives every role its starting permissions and every role-less employee their role; it only adds.
- Every menu item and Overview card in the web app is tied to a permission. Four permissions exist only for that: `branch:read`, `shift:read`, `holiday:read` and `call_script:read`.
- The role lists in `prisma/seed.ts` are a starting point only. The seed fills in a role that has no permissions yet and otherwise leaves it alone, so what a Super Admin changed is kept. Super Admin always gets the full catalog.
