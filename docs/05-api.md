# 05 — API

## Base URL

Local:

```text
http://localhost:3000/api/v1
```

Production:

```text
https://<domain>/api/v1
```

Versioning is in the URL. Breaking changes require `/api/v2`.

## Documentation

Swagger UI will be generated from NestJS decorators:

```text
GET /api/docs
GET /api/docs-json
```

Do not manually maintain a separate endpoint list if it can be generated from code.

## Conventions

| Item | Rule |
|---|---|
| Format | JSON |
| Charset | UTF-8 |
| IDs | UUID strings |
| Dates | ISO 8601 UTC |
| Money | integer minor units plus `currency` |
| Auth | `Authorization: Bearer <access-token>` |
| Refresh cookie | `refresh_token`, httpOnly/Secure/SameSite |
| Request IDs | `X-Request-Id` header or generated |
| Idempotency | `Idempotency-Key` header on writes that can be retried |

## Tenant context

The active organization comes from the JWT `orgId` claim. Clients do not send `organizationId` on normal requests.

```text
1. Login creates a session with one active organization.
2. Access token contains that organizationId.
3. Tenant guard loads membership and effective permissions for that organization.
4. Every query, cache key, audit row, event, and WebSocket room uses that organizationId.
5. To change organization, call POST /auth/switch-organization and use the new access token.
```

Client-supplied organization ids are ignored or rejected. Global Super Admin still uses an active organization context and must switch explicitly for cross-organization work.

## Pagination

Use page-based pagination by default:

```http
GET /api/v1/employees?page=1&limit=50
```

Response:

```json
{
  "data": [],
  "meta": {
    "page": 1,
    "limit": 50,
    "total": 132,
    "totalPages": 3
  }
}
```

Maximum `limit`: 100.

## Filtering and sorting

```http
GET /api/v1/employees?departmentId=<uuid>&status=ACTIVE&sort=-createdAt
```

- Prefix sort field with `-` for descending.
- Allowlist sortable fields to prevent arbitrary SQL ordering.
- Validate all query parameters.

## Success responses

Single resource:

```json
{
  "data": {
    "id": "uuid",
    "email": "user@example.com"
  }
}
```

Mutation:

```json
{
  "data": {
    "id": "uuid"
  },
  "message": "Employee created"
}
```

## Error format

```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Request validation failed",
    "details": [
      {
        "field": "email",
        "message": "must be a valid email"
      }
    ],
    "requestId": "uuid"
  }
}
```

## Status codes

| Code | Meaning |
|---|---|
| 200 | Success |
| 201 | Created |
| 204 | No content |
| 400 | Bad request / validation |
| 401 | Authentication required or invalid |
| 403 | Authenticated but not permitted |
| 404 | Not found or hidden by policy |
| 409 | Conflict |
| 422 | Semantic validation failure |
| 429 | Rate limited |
| 500 | Internal error |
| 503 | Dependency unavailable |

## Endpoint inventory

### Health

```http
GET  /api/v1/health/live
GET  /api/v1/health/ready
```

### Auth

```http
POST /api/v1/auth/login
POST /api/v1/auth/refresh
POST /api/v1/auth/logout
POST /api/v1/auth/logout-all
POST /api/v1/auth/change-password
POST /api/v1/auth/switch-organization
GET  /api/v1/auth/me
GET  /api/v1/auth/organizations
```

### Users and admin

```http
GET    /api/v1/admin/organizations
POST   /api/v1/admin/organizations
GET    /api/v1/admin/organizations/:orgId/users
GET    /api/v1/admin/organizations/:orgId/users/:id
PATCH  /api/v1/admin/organizations/:orgId/users/:id
POST   /api/v1/admin/organizations/:orgId/users/:id/status
POST   /api/v1/admin/organizations/:orgId/users/:id/roles
DELETE /api/v1/admin/organizations/:orgId/users/:id/roles/:roleId
GET    /api/v1/admin/organizations/:orgId/users/:id/permissions
POST   /api/v1/admin/organizations/:orgId/users/:id/permissions/grant
POST   /api/v1/admin/organizations/:orgId/users/:id/permissions/revoke
POST   /api/v1/admin/organizations/:orgId/users/:id/password-reset
GET    /api/v1/admin/roles
POST   /api/v1/admin/roles/:roleId/permissions
DELETE /api/v1/admin/roles/:roleId/permissions/:permissionKey
GET    /api/v1/admin/permissions
```

`POST .../password-reset` (`user:update`) is for a person who forgot their password: it emails them a one-time link to `<frontend>/reset-password?token=...`, valid for 60 minutes, and returns `{ outcome: "sent" | "failed", sentTo, expiresInMinutes }`. The current password keeps working until the link is used. Using it (`POST /auth/invitations/accept`, the same route as an invitation; `GET /auth/invitations/:token` returns `purpose: "PASSWORD_RESET"`) sets the new password, clears any lockout and signs the person out everywhere. It is refused for someone who has not created a password yet (`400 NO_PASSWORD_YET`, resend the invitation instead) and for an account that is not active (`400 USER_NOT_ACTIVE`). Only the hash of the token is stored (`user_invitations.purpose`).

`GET .../users` returns each member with `roles` (`[{ id, name }]`) and `overrides` (`[{ permissionKey, effect }]`, the permissions granted to or denied that one person).

The two `roles/:roleId/permissions` routes change what a whole role may do (body `{ "permissionKey": "lead:read" }` to add). They need `permission:grant` / `permission:revoke` **and** the Super Admin role, because roles are shared by every organization. The Super Admin role itself cannot be edited (`400 ROLE_NOT_EDITABLE`). Every holder's cached permissions are dropped, so the change applies on their next request. `prisma/seed.ts` only fills in a role that has no permissions yet, so re-running the seed keeps changes made here.

### Employees — v1

```http
GET    /api/v1/employees
POST   /api/v1/employees
GET    /api/v1/employees/:id
PATCH  /api/v1/employees/:id
POST   /api/v1/employees/:id/delete-code
DELETE /api/v1/employees/:id
GET    /api/v1/departments
GET    /api/v1/designations
POST   /api/v1/designations
PATCH  /api/v1/designations/:id
DELETE /api/v1/designations/:id
```

Departments are a fixed list — Finance, Support, Tech, Telemarketers — created with every organization, so there is no endpoint to add, rename, or delete one. `GET /departments` returns them with `employeeCount`; the people in one come from `GET /employees?departmentId=<uuid>`.

`POST /employees` does not need `employeeNumber`: when it is left out the server assigns the next number for the organization (`EMP-0001`, `EMP-0002`, ...). Numbers of deleted employees are not reused. `employmentStatus` defaults to `ACTIVE`. An employee with no `managerId` reports to the Super Admin.

`POST /employees` with an `email` also creates the employee's login and emails them an invitation to set a password; see [11-email.md](11-email.md). `POST /employees` assigns the employee number itself: the next free `EMP-0001`, `EMP-0002`, … for the organization (numbers of deleted employees are not reused). `employeeNumber` may still be sent by an import, but the frontend never sends it. New employees are always `ACTIVE`; a status sent by anyone other than Super Admin is ignored on create. Only Super Admin can change `employmentStatus` afterwards (others get `403 PERMISSION_DENIED`), for example to `INACTIVE` or `TERMINATED`. Setting `TERMINATED` records today as the termination date; any other status clears it. An employee with no `managerId` reports to the Super Admin.

Deleting an employee takes two steps, both guarded by `employee:delete`. `POST /employees/:id/delete-code` emails a 6-digit code to the signed-in user (not to the employee) and returns `{ sentTo, expiresInSeconds, resendInSeconds }`, where `sentTo` is the masked address. `DELETE /employees/:id` then needs the body `{ "code": "482913" }`. A code works once, for that user and that employee, for 10 minutes; only its hash is kept, in Redis. A wrong code is `400 DELETE_CODE_INVALID`; a missing, expired, or used code, or one guessed wrong 5 times, is `400 DELETE_CODE_EXPIRED`. Asking for another code within 60 seconds is `429 DELETE_CODE_RECENTLY_SENT`, and a mail failure is `503 DELETE_CODE_NOT_SENT`. Deleting also releases the employee's login link, so the same email can be added again.

Every organization starts with five designations, each tied to a department: **Lead Telemarketer** and **Telemarketer** → Telemarketers, **Accountant** → Finance, **Support Agent** → Support, and **Tech Support** → Tech (`default-departments.ts`); more can be added.

Creating an employee with an email also creates their login and emails an invitation (see `11-email.md`). The response adds `invitation`: `sent`, `failed`, `existing_user`, or `none`.

```text
POST /api/v1/employees/:id/invitation     employee:update   send the invitation again
GET  /api/v1/auth/invitations/:token      public            who the invitation is for
POST /api/v1/auth/invitations/accept      public            { token, password } -> activates the account
```

Designations need `designation:read` to list and `designation:manage` to change. The list returns every designation in the active organization with `employeeCount`. Names are unique per organization ignoring case (`409 DESIGNATION_EXISTS`). `POST` and `PATCH` accept `name`, `description`, and `departmentId` (`null` on `PATCH` removes the link); `PATCH` also accepts `isActive`. When a designation has a department, the server puts every employee given that designation into it — for example Accountant → Finance — whatever `departmentId` the client sends. `DELETE` only works when no employee holds the designation (`409 DESIGNATION_IN_USE`); make it inactive instead. Employees accept `designationId` on create and update (`null` on update removes it), and responses include `designation: { id, name }`.

`organizationId` comes from the JWT and is never accepted in the request body.

### Future employee endpoints — not in v1

Employee documents, leave requests, attendance, and org chart endpoints are intentionally deferred. Their database tables can be added later without changing the tenant model.

### Finance

```http
GET    /api/v1/salaries/employees
GET    /api/v1/salaries/employees/:employeeId
POST   /api/v1/salaries
PATCH  /api/v1/salaries/:id
GET    /api/v1/payroll/runs
POST   /api/v1/payroll/runs
GET    /api/v1/payroll/runs/:id
POST   /api/v1/payroll/runs/:id/recalculate
POST   /api/v1/payroll/runs/:id/finalize
POST   /api/v1/payroll/runs/:id/mark-paid
POST   /api/v1/payroll/runs/:id/cancel
GET    /api/v1/finance/reports/summary?year=2026
GET    /api/v1/finance/reports/payroll-runs/:id/departments
GET    /api/v1/finance/reports/payroll-runs/:id/export
```

Every endpoint is limited to the active organization. Money amounts are returned as strings (`"1500.10"`) and sent as numbers with at most two decimal places. See [Finance](12-finance.md) for permissions and rules.

### Players (ChezaScore platform)

```http
GET /api/v1/players/by-phone?phone=0712345678
GET /api/v1/players/referrals/:code/owner
GET /api/v1/players/referrals/:code/signups?page=1&limit=20
```

All three require `player:read`. See [ChezaScore platform](13-platform.md).

### Audit

```http
GET /api/v1/audit-logs
GET /api/v1/audit-logs/:id
GET /api/v1/audit-logs/export
```

### Analytics

```http
GET /api/v1/analytics/overview?period=month&scope=organization
GET /api/v1/analytics/security
```

`/analytics/overview` requires `analytics:read`. `period` is `day`, `week`, `month`, or `year`; `scope=all` additionally requires `analytics:read:all` and is intended for global Super Admin. It returns one `stats` object with `{ value, previous }` counters for branches, shifts, departments, designations, employees, holidays, messages, and pending leaves. Counters without a backing model return zeros until those modules exist. The departments, designations, and employees counters are left out of `stats` for a user without `department:read`, `designation:read`, or `employee:read` respectively; branches has no permission of its own yet and follows `department:read`. Super Admin always gets all of them.

Telemarketing, support, and tech chart endpoints are future extensions and are not part of v1.

## Example: create employee

Request:

```http
POST /api/v1/employees
Authorization: Bearer <token>
Content-Type: application/json
Idempotency-Key: 9f1c...
```

```json
{
  "employeeNumber": "EMP-0042",
  "firstName": "Amina",
  "lastName": "Khalid",
  "email": "amina@example.com",
  "departmentId": "uuid",
  "jobTitle": "Accountant",
  "employmentStatus": "ACTIVE",
  "hireDate": "2026-11-30"
}
```

Response:

```json
{
  "data": {
    "id": "uuid",
    "employeeNumber": "EMP-0042",
    "employmentStatus": "ACTIVE"
  },
  "message": "Employee created"
}
```

## Validation

- All DTOs use `class-validator`.
- Unknown fields are rejected with `whitelist: true` and `forbidNonWhitelisted: true`.
- File uploads validate MIME type and size.
- All writes validate business rules inside services, not only DTOs.

## Rate limits

| Endpoint | Limit |
|---|---|
| Login | 5 attempts / 15 min / IP + email |
| Refresh | 30 / hour / session |
| Organization switch | 20 / hour / user |
| Password change | 5 / hour / user |
| Audit export | 5 / hour / user |
| Security analytics | 120 / min / user |
| General API | 300 / min / user |

## API generation rules

Use NestJS decorators:

```ts
@ApiTags('employees')
@ApiBearerAuth()
@ApiOperation({ summary: 'Create employee' })
@ApiResponse({ status: 201, description: 'Employee created' })
```

Generate OpenAPI from DTOs so docs stay aligned with implementation.
