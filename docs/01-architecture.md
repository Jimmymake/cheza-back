# 01 — Architecture

## Purpose

This document defines the backend architecture for the Cheza internal company and employee management system.

## Design principles

1. **Modular monolith first.** One deployable API with strong module boundaries is easier to build, test, and debug than many early microservices.
2. **Multi-tenant from day one.** Every request has an active organization; all queries, events, audit logs, caches, and WebSocket rooms are tenant-scoped.
3. **PostgreSQL is authoritative.** Business data, organizations, users, permissions, refresh tokens, audit logs, and outbox events live in PostgreSQL.
4. **Redis is ephemeral.** Use it for caches, rate limits, token denylist, presence, and WebSocket adapter state.
5. **Kafka is an event bus.** Use it for asynchronous domain events and analytics, not request/response flows.
6. **Authorization is centralized.** Guards and policy services enforce permissions for REST and WebSocket access.
7. **Sensitive actions are audited.** Audit logging happens in the same transaction as the business change.
8. **Realtime reads from read models.** WebSockets broadcast aggregated changes, not raw database rows.

## High-level flow

```mermaid
flowchart LR
  Client[Web / Mobile Client] -->|HTTPS| API[NestJS API]
  Client -->|WebSocket| Gateway[Realtime Gateway]
  API --> DB[(PostgreSQL)]
  API --> Redis[(Redis)]
  API --> Outbox[(outbox_events)]
  Publisher[Outbox Publisher] --> Outbox
  Publisher --> Kafka[(Kafka)]
  Kafka --> Consumer[Analytics Consumer]
  Consumer --> Aggregates[(analytics_snapshots)]
  Consumer --> Redis
  Consumer --> Gateway
  Gateway --> Client
```

## Backend modules

| Module | Responsibility |
|---|---|
| `ConfigModule` | Validate environment variables and expose typed config |
| `DatabaseModule` | Prisma client lifecycle and transaction helpers |
| `OrganizationsModule` | Organizations, memberships, and active organization switching |
| `HealthModule` | Liveness/readiness checks for Docker and orchestrators |
| `AuthModule` | Login, refresh, logout, password change, JWT strategy |
| `UsersModule` | User accounts, status, profile, password reset hooks |
| `RbacModule` | Roles, permissions, effective permission resolver |
| `AdminModule` | Super Admin user/role/permission management APIs |
| `EmployeesModule` | Employee records, departments, documents, leave, attendance |
| `AuditModule` | Append-only audit log writer and query API |
| `OutboxModule` | Transactional event records and Kafka publisher |
| `KafkaModule` | Producers, consumers, serialization, DLQ handling |
| `AnalyticsModule` | Aggregation read models and chart query APIs |
| `RealtimeModule` | Socket.IO gateway, subscriptions, permission checks |
| `NotificationsModule` | Future in-app/email notifications from Kafka events |

## Request lifecycle

```text
HTTP request
  -> helmet / CORS / validation / rate limit
  -> JWT auth guard
  -> permission guard
  -> controller
  -> service
  -> Prisma transaction
  -> audit record + outbox event
  -> response
```

Rules:

- Controllers do not contain business rules.
- Services do not write raw SQL unless Prisma cannot express the query.
- Every write that matters to audit or analytics writes an outbox event in the same transaction.
- Errors use a shared exception format.

## Asynchronous lifecycle

```text
API transaction
  -> business row
  -> audit_logs row
  -> outbox_events row

Outbox publisher
  -> Kafka topic

Kafka consumer
  -> update analytics_snapshots
  -> publish realtime event through Redis adapter
  -> WebSocket clients receive chart update
```

## Consistency model

| Area | Model |
|---|---|
| User/employee writes | Strong consistency in PostgreSQL |
| Permission checks | Near-real-time via DB + Redis cache invalidated by `permVer` |
| Audit logs | Strong consistency, same transaction as business write |
| Analytics charts | Eventually consistent, usually seconds or less |
| Notifications | Eventually consistent |

## Runtime processes

Initial deployment:

```text
api             NestJS HTTP + WebSocket server
worker          Kafka consumers and outbox publisher
postgres        PostgreSQL 16
redis           Redis 7
kafka           Kafka KRaft
kafka-ui        Optional local UI
```

`api` and `worker` can share the same codebase with different entrypoints:

```text
src/main.ts
src/worker.ts
```

## Module dependency rules

```text
organizations -> users, rbac, audit
auth -> organizations, users, rbac, audit
rbac -> users, organizations
employees -> organizations, audit, outbox
admin -> organizations, users, rbac, audit
analytics -> organizations, outbox/kafka, realtime
realtime -> organizations, rbac, redis
```

Avoid circular dependencies. Shared cross-cutting code belongs in `common/`.

## Multi-tenancy decision — confirmed

Multi-company support is required from day one.

```text
organizations
organization_users
organization_id on all business/audit/event tables
```

Implementation rules:

- JWT contains an active `orgId`.
- Access tokens are issued per active organization; switching uses `POST /auth/switch-organization`.
- `roles.scope` is `GLOBAL` or `ORGANIZATION`.
- `user_roles` and `user_permissions` carry `organization_id`.
- Global `SUPER_ADMIN` can work across organizations, but each action is audited.
- Every query includes the tenant guard; client-supplied organization ids are ignored.
- Kafka envelopes, audit logs, analytics snapshots, cache keys, and WebSocket rooms include organization id.
- Tenant isolation tests are mandatory before launch.

## Implementation phases

1. Foundation: config, Docker, Prisma, health checks, logging
2. Organizations: organizations, memberships, tenant context guard, switch endpoint
3. Auth: JWT with `organizationId`, httpOnly refresh cookie, rotation, logout, password change
4. RBAC: global vs organization-scoped roles, permissions, Super Admin grant/revoke
5. Employee v1: employee profiles and departments only
6. Audit: append-only logs with `organization_id` and protected query API
7. Kafka: outbox publisher and topic consumers
8. Login/security analytics: aggregation read models
9. Realtime: WebSocket auth, tenant-scoped security channels, chart events
10. Hardening: tenant isolation tests, observability, backups, security review

Finance, telemarketer, support, and tech domain modules are later phases.

## Confirmed decisions

- Multi-company from day one.
- Login/security charts only in v1.
- Super Admin sees all audit logs; other roles see their own category within their organization.
- Refresh tokens are delivered as httpOnly cookies.
- Version 1 employee scope is profiles + departments.

Future work: finance, telemarketer, support, and tech domain modules and chart channels.
