# 02 — Database

## Source of truth

`prisma/schema.prisma` is the source of truth for the database schema.

- All structural changes go through Prisma migrations.
- Never manually edit production tables outside a migration.
- Migration names use: `YYYYMMDDHHMMSS_snake_case_description`.
- Seed data for roles, permissions, and the first Super Admin lives in `prisma/seed.ts`.

## Conventions

| Item | Convention |
|---|---|
| Primary keys | UUID |
| Timestamps | `TIMESTAMPTZ`, stored in UTC |
| Database columns | `snake_case` |
| Prisma fields | `camelCase` mapped to `snake_case` |
| Soft delete | `deleted_at` where user recovery is needed |
| Money | integer minor units, e.g. cents, plus currency code |
| JSON | PostgreSQL `JSONB` |
| Enums | PostgreSQL enums or Prisma enums |

Every table should have:

```text
id
created_at
updated_at
```

Audit and event tables should not be updated after creation.

## Schema groups

### Tenancy

#### `organizations`

```text
id          UUID PK
name        TEXT
slug        TEXT UNIQUE
status      enum: ACTIVE, SUSPENDED, ARCHIVED
settings    JSONB
created_at  TIMESTAMPTZ
updated_at  TIMESTAMPTZ
```

#### `organization_users`

```text
organization_id UUID FK
user_id         UUID FK
status          enum: ACTIVE, INVITED, SUSPENDED
is_default      BOOLEAN
invited_by      UUID FK nullable
created_at      TIMESTAMPTZ
updated_at      TIMESTAMPTZ
PRIMARY KEY (organization_id, user_id)
```

A user may belong to multiple organizations. The active organization is stored in the session and included in the JWT as `orgId`.

### Identity and access

#### `users`

```text
id                    UUID PK
email                 CITEXT UNIQUE
phone                 VARCHAR nullable
password_hash         TEXT
first_name            TEXT
last_name             TEXT
status                enum: ACTIVE, SUSPENDED, INACTIVE, PASSWORD_RESET_REQUIRED
failed_login_attempts INTEGER
locked_until          TIMESTAMPTZ nullable
must_change_password  BOOLEAN
last_login_at         TIMESTAMPTZ nullable
created_at            TIMESTAMPTZ
updated_at            TIMESTAMPTZ
deleted_at            TIMESTAMPTZ nullable
```

Users are global identities. Organization membership and role scope are stored per organization in `organization_users`, `user_roles`, and `user_permissions`.

#### `roles`

```text
id          UUID PK
name        TEXT UNIQUE
description TEXT nullable
scope       enum: GLOBAL, ORGANIZATION
is_system   BOOLEAN
created_at  TIMESTAMPTZ
updated_at  TIMESTAMPTZ
```

Seed roles:

```text
SUPER_ADMIN
FINANCE
TELEMARKETER
SUPPORT
TECH
```

#### `permissions`

```text
id          UUID PK
key         TEXT UNIQUE
category    TEXT
description TEXT
created_at  TIMESTAMPTZ
updated_at  TIMESTAMPTZ
```

#### `role_permissions`

```text
role_id        UUID FK
permission_id  UUID FK
PRIMARY KEY (role_id, permission_id)
```

#### `user_roles`

```text
organization_id UUID FK nullable
user_id         UUID FK
role_id         UUID FK
assigned_by     UUID FK nullable
created_at      TIMESTAMPTZ
PRIMARY KEY (organization_id, user_id, role_id)

GLOBAL roles use NULL organization_id. ORGANIZATION roles require organization_id.
```

#### `user_permissions`

```text
organization_id UUID FK nullable
user_id         UUID FK
permission_id   UUID FK
effect          enum: GRANT, DENY
granted_by      UUID FK
reason          TEXT nullable
created_at      TIMESTAMPTZ
PRIMARY KEY (organization_id, user_id, permission_id)

Organization-scoped overrides require organization_id. GLOBAL overrides use NULL.
```

#### `sessions`

```text
id              UUID PK
user_id         UUID FK
organization_id UUID FK
status          enum: ACTIVE, REVOKED, EXPIRED
ip_address      INET nullable
user_agent      TEXT nullable
permission_ver  INTEGER
created_at      TIMESTAMPTZ
last_used_at    TIMESTAMPTZ
revoked_at      TIMESTAMPTZ nullable
```

#### `refresh_tokens`

```text
id              UUID PK
session_id      UUID FK
user_id         UUID FK
organization_id UUID FK
family_id       UUID
token_hash      TEXT UNIQUE
expires_at      TIMESTAMPTZ
revoked_at      TIMESTAMPTZ nullable
replaced_by     UUID nullable
created_at      TIMESTAMPTZ

The organization id mirrors the session's active organization at issue time.
```

### Employee management

#### `user_invitations`

```text
id              UUID PK
organization_id UUID FK
user_id         UUID FK
token_hash      TEXT UNIQUE     -- SHA-256 of the emailed token; the token is never stored
expires_at      TIMESTAMPTZ
accepted_at     TIMESTAMPTZ nullable
invited_by      UUID
created_at      TIMESTAMPTZ
```

One-time links that let an invited employee create their password. `users.status` has an `INVITED` value for accounts waiting on one.

#### `designations`

```text
id              UUID PK
organization_id UUID FK
name            TEXT            -- unique per organization
description     TEXT nullable
is_active       BOOLEAN         -- inactive ones cannot be newly assigned
department_id   UUID FK nullable -- department its holders belong to
created_at      TIMESTAMPTZ
updated_at      TIMESTAMPTZ
```

A designation is a managed job title. `employees.designation_id` (nullable FK, `ON DELETE SET NULL`) links an employee to one. While linked, `employees.job_title` always equals the designation name: assigning sets it, renaming the designation updates every holder, and removing the designation from an employee clears it. The same holds for the department when the designation names one (`department_id`): assigning the designation places the employee in that department, a department sent by the client is ignored while the designation is held, and changing the designation's department moves every holder. `job_title` on its own is still accepted as free text for employees with no designation. The migration turned the job titles already on employees into designations and linked them.

#### `departments`

A fixed list per organization: Finance, Support, Tech, Telemarketers (`src/modules/employees/default-departments.ts`). Rows are created with the organization and by the seed; the API cannot add or remove them.

```text
id              UUID PK
organization_id UUID FK
name            TEXT
parent_id       UUID FK nullable
head_id         UUID FK nullable
is_active       BOOLEAN
created_at      TIMESTAMPTZ
updated_at      TIMESTAMPTZ
UNIQUE (organization_id, name)
```

#### `employees`

```text
id                UUID PK
organization_id   UUID FK
user_id           UUID FK nullable
employee_number   TEXT
first_name        TEXT
UNIQUE (organization_id, employee_number)
UNIQUE (organization_id, user_id)
last_name         TEXT
email             CITEXT nullable
phone             TEXT nullable
department_id     UUID FK nullable
job_title         TEXT nullable
employment_status enum: ACTIVE, PROBATION, ON_LEAVE, TERMINATED
hire_date         DATE nullable
termination_date  DATE nullable
manager_id        UUID FK nullable
created_by        UUID FK
updated_by        UUID FK
created_at        TIMESTAMPTZ
updated_at        TIMESTAMPTZ
deleted_at        TIMESTAMPTZ nullable
```

#### `employee_documents`

```text
id              UUID PK
organization_id UUID FK
employee_id     UUID FK
title           TEXT
document_type TEXT
file_key      TEXT
file_name     TEXT
mime_type     TEXT
file_size     BIGINT
uploaded_by   UUID FK
created_at    TIMESTAMPTZ
```

#### `leave_requests` — future

```text
id              UUID PK
organization_id UUID FK
employee_id     UUID FK
leave_type      enum: ANNUAL, SICK, MATERNITY, PATERNITY, UNPAID, OTHER
start_date    DATE
end_date      DATE
reason        TEXT
status        enum: PENDING, APPROVED, REJECTED, CANCELLED
reviewed_by   UUID FK nullable
reviewed_at   TIMESTAMPTZ nullable
created_at    TIMESTAMPTZ
updated_at    TIMESTAMPTZ
```

#### `attendance_records` — future

```text
id              UUID PK
organization_id UUID FK
employee_id     UUID FK
recorded_at     TIMESTAMPTZ
check_in      TIMESTAMPTZ nullable
check_out     TIMESTAMPTZ nullable
status        enum: PRESENT, ABSENT, LATE, HALF_DAY, REMOTE
source        TEXT
created_at    TIMESTAMPTZ
```

### Domain module tables

Tables can be added when those modules are implemented:

```text
leads
calls
tickets
ticket_comments
devices
assets
```

Every future business table must include `organization_id` and tenant-scoped indexes. Do not create business tables early without defined workflows. Version 1 implements only employee profiles and departments.

### Finance

Implemented in the `20261202180000_finance` migration. See [Finance](12-finance.md) for the rules.

#### `salary_records`

One row per pay change for an employee. Rows are never deleted; adding a new row closes the previous one.

```text
id              UUID PK
organization_id UUID FK organizations
employee_id     UUID FK employees
currency        CHAR(3)
base_salary     DECIMAL(14,2)
allowances      DECIMAL(14,2)
deductions      DECIMAL(14,2)
effective_from  DATE
effective_to    DATE NULL        -- NULL means still current
notes           TEXT NULL
created_by, updated_by, created_at, updated_at
UNIQUE (organization_id, employee_id, effective_from)
CHECK amounts >= 0, effective_to >= effective_from
```

#### `payroll_runs`

```text
id              UUID PK
organization_id UUID FK organizations
period_year, period_month, currency
status          DRAFT | FINALIZED | PAID | CANCELLED
employee_count, total_gross, total_deductions, total_net
notes, created_by, finalized_by, finalized_at, paid_at, cancelled_at
UNIQUE (organization_id, period_year, period_month, currency) WHERE status <> 'CANCELLED'
```

The partial unique index is written by hand in the migration because Prisma cannot express it in `schema.prisma`.

#### `payroll_items`

One row per employee in a run. Amounts are copied from the salary record so later salary changes never alter a run.

```text
id, organization_id, payroll_run_id, employee_id, salary_record_id
currency, base_salary, allowances, deductions, gross, net
UNIQUE (payroll_run_id, employee_id)
```

### Audit and events

#### `audit_logs`

```text
id              UUID PK
organization_id UUID FK nullable
occurred_at     TIMESTAMPTZ
actor_id        UUID FK nullable
actor_email   TEXT nullable
actor_role    TEXT nullable
action        TEXT
category      TEXT
target_type   TEXT nullable
target_id     TEXT nullable
ip_address    INET nullable
user_agent    TEXT nullable
correlation_id UUID
metadata      JSONB
previous_hash TEXT
hash          TEXT
```

#### `outbox_events`

```text
id              UUID PK
organization_id UUID FK nullable
topic           TEXT
event_key     TEXT
event_type    TEXT
version       INTEGER
payload       JSONB
occurred_at   TIMESTAMPTZ
published_at  TIMESTAMPTZ nullable
attempts      INTEGER
last_error    TEXT nullable
created_at    TIMESTAMPTZ
```

#### `analytics_snapshots`

```text
id              UUID PK
organization_id UUID FK
metric_key      TEXT
dimension       TEXT nullable
value           NUMERIC
bucket_at       TIMESTAMPTZ
updated_at      TIMESTAMPTZ
UNIQUE (organization_id, metric_key, dimension, bucket_at)
```

## Important indexes

```sql
CREATE INDEX organization_users_user_idx ON organization_users (user_id);
CREATE INDEX users_email_idx ON users (email);
CREATE INDEX employees_org_department_idx ON employees (organization_id, department_id);
CREATE INDEX employees_org_status_idx ON employees (organization_id, employment_status);
CREATE INDEX audit_org_actor_time_idx ON audit_logs (organization_id, actor_id, occurred_at DESC);
CREATE INDEX audit_org_action_time_idx ON audit_logs (organization_id, action, occurred_at DESC);
CREATE INDEX outbox_unpublished_idx ON outbox_events (published_at, created_at);
CREATE INDEX refresh_token_hash_idx ON refresh_tokens (token_hash);
CREATE INDEX analytics_org_metric_time_idx ON analytics_snapshots (organization_id, metric_key, bucket_at DESC);
```

## Audit hash chain

```text
hash = sha256(previous_hash + canonical_json(entry_without_hash))
```

The first entry uses a configured genesis hash. This makes tampering detectable if someone changes an old row.

## Data retention

| Data | Retention |
|---|---|
| Access token denylist | Until token expiry |
| Refresh tokens | Until expiry or revocation, then purge after 30 days |
| Audit logs | 24 months by default, configurable |
| Analytics snapshots | 24 months by default |
| Outbox events | 30 days after successful publish |

Retention jobs must themselves write audit logs.

## Migrations workflow

```bash
npx prisma migrate dev --name add_employee_documents
npx prisma generate
npx prisma migrate deploy
```

Production migrations run before the new API version starts accepting traffic.
