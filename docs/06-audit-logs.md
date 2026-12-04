# 06 — Audit Logs

## Goal

Record security-relevant and sensitive actions in an append-only log that the frontend can display.

Audit logs answer:

```text
Who did what, to what, when, from where, and why?
```

## Core rules

1. Logs are **append-only**.
2. No update or delete endpoint exists.
3. Logs are written in the same PostgreSQL transaction as the business change.
4. Secrets, passwords, tokens, and raw card/payroll data are never logged.
5. Failed and successful sensitive actions are both logged.
6. Direct database modification is considered a security incident.

## Event naming

Format:

```text
category.action
```

Examples:

```text
auth.login_success
auth.login_failed
permission.granted
permission.revoked
employee.updated
salary.viewed
audit.exported
```

Categories:

```text
auth
user
role
permission
employee
department
designation
leave
attendance
salary
payroll
lead
call
ticket
device
asset
audit
analytics
data
```

## Events to log

### Authentication

```text
auth.login_success
auth.login_failed
auth.logout
auth.logout_all
auth.refreshed
auth.refresh_reuse_detected
auth.password_changed
auth.password_reset_requested
auth.password_reset_completed
auth.access_denied
auth.organization_switched
```

### Organizations

```text
organization.created
organization.updated
organization.status_changed
organization_member.added
organization_member.removed
organization_member.status_changed
```

### Users and permissions

```text
user.created
user.updated
user.status_changed
role.assigned
role.removed
permission.granted
permission.revoked
```

### Employee data

```text
employee.created
employee.updated
employee.deleted
employee.restored
employee.exported
employee_document.uploaded
employee_document.viewed
employee_document.deleted
department.created
department.updated
department.deleted
user.invited
user.invitation_resent
user.invitation_accepted
designation.created
designation.updated
designation.deleted
leave.created
leave.approved
leave.rejected
attendance.updated
```

### Finance

```text
salary.viewed
salary.created
salary.updated
payroll.created
payroll.recalculated
payroll.finalized
payroll.paid
payroll.cancelled
finance.report.exported
```

Finance audit entries never contain money amounts. They record who, which employee or run, and which fields changed.

### Support, telemarketing, tech

```text
ticket.created
ticket.assigned
ticket.closed
lead.created
lead.assigned
call.recorded
device.assigned
device.returned
asset.updated
```

### Audit/analytics access

```text
audit.read
audit.exported
analytics.read
analytics.exported
data.exported
```

## Stored fields

```text
id
organization_id
occurred_at
actor_id
actor_email
actor_role
action
category
target_type
target_id
ip_address
user_agent
correlation_id
metadata
previous_hash
hash
```

Example metadata:

```json
{
  "changedFields": ["jobTitle", "departmentId"],
  "before": {
    "jobTitle": "Officer"
  },
  "after": {
    "jobTitle": "Senior Officer"
  },
  "reason": "Promotion"
}
```

Redact fields such as:

```text
password
password_hash
refresh_token
access_token
api_key
secret
bank_account
national_id
```

## Hash chain

Each entry includes the hash of the previous entry:

```text
hash = sha256(previous_hash + canonical_json(entry_without_hash))
```

Genesis entry uses a configured `AUDIT_GENESIS_HASH`.

Verification job:

```text
1. Read logs ordered by occurred_at and id
2. Recompute each hash
3. Report broken chain entries
4. Write audit.integrity_check_failed
```

## Visibility rules

Visibility follows **permissions**, not role names (`PERMISSION_CATEGORIES` in `src/modules/audit/audit.service.ts`). Everyone with `audit:read` sees their own entries; each permission below adds an area, within the active organization only.

| Permission | Areas it opens |
|---|---|
| `salary:read` / `payroll:read` / `finance:report:read` | `salary.*` / `payroll.*` / `finance.*` |
| `lead:read:all` / `call:read:all` | `lead.*` / `call.*` for the whole team |
| `campaign:manage` | `campaign.*` |
| `ticket:read:all` | `ticket.*`, `ticket_comment.*` |
| `device:read` / `asset:read` / `security:event:read` / `tech:report:read` | `device.*` / `asset.*` / `security.*` / `tech.*` |
| `auth:report:read` | `auth.*` (everyone's sign-ins) |
| `employee:read:all` / `department:read` / `designation:read` | `employee.*` / `department.*` / `designation.*` |
| `user:read` | `user.*`, `role.*`, `permission.*` |
| `audit:read:all` | Everything in the active organization |

Plain `lead:read`, `call:read` and `ticket:read` open nothing: a telemarketer sees only their own entries, never another telemarketer's. Global `SUPER_ADMIN` sees all organizations and all areas; nobody else can see another organization's log.

`GET /audit-logs` also takes `hideRoutine=true` to leave out session renewals (`auth.refreshed`), and each entry carries `actor` (`firstName`, `lastName`, `email`).

## Endpoints

```http
GET /api/v1/audit-logs
GET /api/v1/audit-logs/:id
GET /api/v1/audit-logs/export
```

Filters:

```text
organizationId
actorId
action
category
targetType
targetId
from
to
page
limit
sort
```

Example:

```http
GET /api/v1/audit-logs?category=auth&from=2026-11-01T00:00:00Z&to=2026-12-01T00:00:00Z&page=1&limit=50
```

## Frontend display

Recommended columns:

```text
Organization
Time
Actor
Action
Category
Target
IP address
Status / result
Details
```

Details drawer shows metadata without redacted values.

## Writing logs

Use an injected service:

```ts
await this.audit.log({
  action: 'permission.granted',
  category: 'permission',
  actorId,
  targetType: 'user',
  targetId: userId,
  metadata: { permissionKey, reason },
  tx,
});
```

Passing the active Prisma transaction ensures the audit row and business change commit together.

## Retroactive logging

There is no normal retroactive log endpoint. A migration may create a one-time import log that documents:

```text
who authorized it
why
what was imported
source file hash
```

## Retention

- Default: 24 months.
- Older logs move to cold storage or are deleted only through an approved retention job.
- Retention deletion itself writes an audit log.
- Legal/compliance requirements may change this period.

## Alerts

Send alerts for:

```text
auth.login_failed spike
auth.refresh_reuse_detected
auth.organization_switched by SUPER_ADMIN
auth.cross_organization_denied
permission.granted to global SUPER_ADMIN
permission.revoked from last global SUPER_ADMIN
audit.exported across organizations
salary.viewed bulk access
data.exported
audit hash chain broken
```
