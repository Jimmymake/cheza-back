# 07 — Kafka Events

## Goal

Use Kafka for asynchronous domain events, analytics updates, and future integrations.

Kafka is not used for:

```text
login checks
permission checks
synchronous API validation
request/response workflows
```

PostgreSQL remains the source of truth.

## Topics

| Topic | Purpose |
|---|---|
| `auth.events` | Login, logout, refresh, security events |
| `user.events` | User create/update/status changes |
| `employee.events` | Employee/department/leave/attendance changes |
| `permission.events` | Role and permission changes |
| `audit.events` | Audit log created notifications |
| `analytics.events` | Metric updates for charts |
| `notification.events` | Future in-app/email notifications |
| `*.dlq` | Dead letter queue for failed consumers |

Topics are shared across organizations. Every event carries `organizationId`; we do not create one topic per organization in v1.

Topic names will be prefixed per environment:

```text
dev.auth.events
staging.auth.events
prod.auth.events
```

## Event envelope

Every event uses the same envelope:

```json
{
  "id": "uuid",
  "type": "employee.created",
  "version": 1,
  "topic": "employee.events",
  "occurredAt": "2026-11-30T10:00:00Z",
  "organizationId": "organization-uuid",
  "actorId": "uuid",
  "correlationId": "uuid",
  "key": "organization-uuid:employee-uuid",
  "payload": {}
}
```

Rules:

- `id` is unique and used for consumer idempotency.
- `key` groups related events. Use entity id where possible.
- `version` allows schema evolution.
- `occurredAt` is UTC.
- `correlationId` links API request, audit log, and event.

## Example events

### `employee.created`

```json
{
  "id": "event-uuid",
  "type": "employee.created",
  "version": 1,
  "occurredAt": "2026-11-30T10:00:00Z",
  "organizationId": "org-uuid",
  "actorId": "admin-uuid",
  "correlationId": "request-uuid",
  "key": "org-uuid:employee-uuid",
  "payload": {
    "employeeId": "employee-uuid",
    "departmentId": "department-uuid",
    "employmentStatus": "ACTIVE",
    "hireDate": "2026-11-30"
  }
}
```

### `permission.revoked`

```json
{
  "id": "event-uuid",
  "type": "permission.revoked",
  "version": 1,
  "occurredAt": "2026-11-30T10:05:00Z",
  "organizationId": "org-uuid",
  "actorId": "admin-uuid",
  "correlationId": "request-uuid",
  "key": "org-uuid:user-uuid",
  "payload": {
    "userId": "user-uuid",
    "permissionKey": "employee:export",
    "reason": "Access no longer required"
  }
}
```

## Transactional outbox

Never write directly to Kafka inside the API business transaction.

```text
BEGIN;
  insert/update business table;
  insert audit_logs row;
  insert outbox_events row;
COMMIT;

Outbox publisher:
  read unpublished rows;
  publish to Kafka;
  mark published_at;
```

Benefits:

- No lost events when Kafka is down.
- Audit and business change commit together.
- Events can be replayed from PostgreSQL if needed.

## Outbox publisher

Responsibilities:

```text
1. Poll outbox_events where published_at IS NULL
2. Respect max batch size
3. Publish with event id as Kafka key/header for idempotency
4. Retry with exponential backoff
5. Mark published_at on success
6. Record last_error and attempts on failure
7. Move permanently failed events to DLQ after max attempts
```

Recommended settings:

```text
poll interval: 1s
batch size: 100
max attempts: 10
retry strategy: exponential backoff with jitter
```

## Consumers

### Analytics consumer — v1

```text
auth.events        -> active users, logins by hour, failed logins, refresh reuse
```

Version 1 writes only login/security metrics to `analytics_snapshots`, then emits `analytics.events.metric_updated` for WebSockets.

Future consumers, not enabled in v1:

```text
employee.events    -> employee counts by department/status
permission.events  -> permission activity chart
ticket events      -> tickets opened/resolved
lead/call events   -> calls handled, leads converted
```

All consumers group by `organizationId`. A consumer must never emit an event into another organization's room.

### Audit notification consumer

```text
audit.events -> alerting rules and optional search index
```

### Notification consumer

```text
permission.events -> notify affected user
employee.events   -> notify employee/admin
```

## Idempotency

Consumers must assume at-least-once delivery.

Store processed event ids:

```text
processed_events(id UUID PK, consumer_name TEXT, processed_at TIMESTAMPTZ)
```

Consumer flow:

```text
1. Begin transaction
2. Try insert processed_events(id, consumer)
3. If duplicate, acknowledge and stop
4. Apply business/analytics change
5. Commit
6. Acknowledge Kafka offset
```

## Ordering

Kafka ordering is guaranteed only within a partition.

- Use `organizationId:entityId` as event key.
- Events for the same entity in the same organization go to the same partition.
- Do not depend on global ordering.
- Consumers must never fan out across organizations without an explicit policy.

## Tenant isolation

- Every event must have a non-null `organizationId` except global administrative events.
- Global events use `organizationId: null` and must be handled only by global Super Admin workflows.
- Consumers must not emit to another organization's room or cache key.
- Replaying events preserves the original `organizationId`; replay must not reassign tenant context.
- Test each consumer with two organizations and assert no cross-organization writes.

## Schema evolution

- Add fields only in minor versions.
- Do not remove or rename fields without a new major version.
- Consumers ignore unknown fields.
- Producers include `version`.
- Breaking changes use `type` suffix or new topic version.

## Local Kafka

Docker Compose will run Kafka in KRaft mode. Local topics can be auto-created for development. Production topics should be pre-created with:

```text
partitions: 6
replication factor: 3
retention: 7 days
compact where appropriate
```

## Observability

Track:

```text
outbox unpublished count
oldest unpublished age
publish failures
consumer lag
DLQ count
events published per minute
events consumed per minute
```

Alert if:

```text
oldest unpublished event > 5 minutes
consumer lag grows for 10 minutes
DLQ receives events
publish failure rate > 1%
```
