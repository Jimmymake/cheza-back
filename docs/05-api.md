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
GET    /api/v1/admin/roles
GET    /api/v1/admin/permissions
```

### Employees — v1

```http
GET    /api/v1/employees
POST   /api/v1/employees
GET    /api/v1/employees/:id
PATCH  /api/v1/employees/:id
DELETE /api/v1/employees/:id
GET    /api/v1/departments
POST   /api/v1/departments
PATCH  /api/v1/departments/:id
```

`organizationId` comes from the JWT and is never accepted in the request body.

### Future employee endpoints — not in v1

Employee documents, leave requests, attendance, salary/payroll, and org chart endpoints are intentionally deferred. Their database tables can be added later without changing the tenant model.

### Audit

```http
GET /api/v1/audit-logs
GET /api/v1/audit-logs/:id
GET /api/v1/audit-logs/export
```

### Analytics

```http
GET /api/v1/analytics/overview
GET /api/v1/analytics/security
```

Finance, telemarketing, support, and tech chart endpoints are future extensions and are not part of v1.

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
