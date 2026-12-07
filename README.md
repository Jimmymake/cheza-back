# Cheza Back

Backend for the multi-company internal company and employee management system.

**Status:** design documentation. Code scaffolding has not been created yet.

## What this system covers

- Multi-company organizations with strict tenant scoping
- Authentication with JWT access tokens and rotating refresh tokens delivered in httpOnly cookies
- Global Super Admin plus organization-scoped Finance, Telemarketer, Support, and Tech roles
- Fine-grained permissions granted/revoked per user per organization by Super Admin
- Employee profiles and departments in version 1
- Append-only audit logs: Super Admin sees all; other roles see their own category within their organization
- Login/security realtime charts over WebSockets
- Kafka domain events and Docker-based local development

## Target stack

| Layer | Technology |
|---|---|
| Runtime | Node.js 22 LTS |
| Language | TypeScript |
| Framework | NestJS |
| Database | PostgreSQL 16 |
| ORM / migrations | Prisma |
| Cache / ephemeral state | Redis 7 |
| Event bus | Apache Kafka, KRaft mode |
| Realtime | Socket.IO WebSockets |
| API docs | NestJS Swagger / OpenAPI |
| Local infrastructure | Docker Compose |

## Backend shape

We will start as a **modular monolith**, not many microservices. One API process contains modules for organizations, auth, users, RBAC, employees, audit, analytics, outbox publishing, and realtime events. Kafka consumers can run in the same process initially or as separate worker processes.

Every request has an active organization from the JWT. All database queries, cache keys, Kafka events, audit logs, and WebSocket rooms are tenant-scoped.

## Documentation

1. [Architecture](docs/01-architecture.md)
2. [Database](docs/02-database.md)
3. [Authentication](docs/03-authentication.md)
4. [RBAC and permissions](docs/04-rbac-permissions.md)
5. [API](docs/05-api.md)
6. [Audit logs](docs/06-audit-logs.md)
7. [Kafka events](docs/07-kafka-events.md)
8. [WebSocket charts](docs/08-websocket-charts.md)
9. [Deployment](docs/09-deployment.md)
10. [Security](docs/10-security.md)
11. [Email](docs/11-email.md)
12. [Finance](docs/12-finance.md)
13. [ChezaScore platform](docs/13-platform.md)
14. [Telemarketing](docs/14-telemarketing.md)
15. [Tickets](docs/15-tickets.md)
16. [Attendance](docs/16-attendance.md)

## Planned repository structure

```text
cheza-back/
  README.md
  docs/
  src/
    main.ts
    worker.ts
    app.module.ts
    common/
    config/
    modules/
      organizations/
      auth/
      users/
      rbac/
      employees/
      audit/
      analytics/
      outbox/
      realtime/
      health/
    prisma/
      schema.prisma
      migrations/
      seed.ts
  test/
  docker-compose.yml
  Dockerfile
  .env.example
```

## Planned commands

These commands will exist after scaffolding:

```bash
docker compose up -d
npm install
npx prisma migrate dev
npx prisma db seed
npm run start:dev
npm run start:worker
npm test
npm run test:e2e
```

## Locked design decisions

- Multi-company from day one; every business table and event carries `organization_id`.
- PostgreSQL is the source of truth.
- Access tokens are short-lived JWTs containing the active `organizationId`.
- Refresh tokens rotate, are stored hashed in PostgreSQL, and are delivered as httpOnly cookies.
- Redis is temporary/performance state, not permanent source of truth.
- Global `SUPER_ADMIN` manages all organizations; other roles are scoped to one organization.
- Roles define baseline permissions; Super Admin can grant/revoke per user per organization.
- Version 1 employee scope is profiles + departments.
- Version 1 realtime charts cover login/security metrics only.
- Audit logs are append-only; Super Admin sees all, other roles see their own category within their organization.
- Kafka carries events; it is not used for synchronous authorization.
- WebSocket chart events are permission-checked and tenant-scoped.

## Confirmed answers

1. Tenancy: **multi-company now**
2. Charts: **login/security only**
3. Audit access: **Super Admin all, other roles scoped**
4. Refresh token: **httpOnly cookie**
5. V1 employee features: **profiles + departments**
