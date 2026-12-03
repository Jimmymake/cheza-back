# 09 — Deployment

## Local development services

`docker-compose.yml` will define:

| Service | Image / build | Purpose |
|---|---|---|
| `api` | local Dockerfile | NestJS HTTP + WebSocket API |
| `worker` | local Dockerfile | Kafka consumers + outbox publisher |
| `postgres` | `postgres:16` | Primary database |
| `redis` | `redis:7-alpine` | Cache, denylist, rate limits, socket adapter |
| `kafka` | `apache/kafka:3.9.1` | Kafka in KRaft mode |
| `kafka-ui` | `provectuslabs/kafka-ui` | Optional local inspection |

Host ports are configurable through `.env` so local port conflicts are easy to avoid:

```text
API_HOST_PORT         default 3000
POSTGRES_HOST_PORT    default 5432
REDIS_HOST_PORT       default 6379
KAFKA_HOST_PORT       default 9092
KAFKA_UI_HOST_PORT    default 8080
```

For example, the checked-in local `.env` uses `55432`, `56379`, and `59092` for Postgres, Redis, and Kafka because port `5432` was already occupied.

## Docker Compose shape

```yaml
services:
  postgres:
    image: postgres:16
    environment:
      POSTGRES_DB: cheza
      POSTGRES_USER: cheza
      POSTGRES_PASSWORD: cheza
    ports:
      - "${POSTGRES_HOST_PORT:-5432}:5432"
    volumes:
      - postgres_data:/var/lib/postgresql/data
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U cheza -d cheza"]
      interval: 5s
      timeout: 3s
      retries: 10

  redis:
    image: redis:7-alpine
    ports:
      - "${REDIS_HOST_PORT:-6379}:6379"
    volumes:
      - redis_data:/data

  kafka:
    image: apache/kafka:3.9.1
    environment:
      CLUSTER_ID: MkU3OEVBNTcwNTJENDM2Qk
      KAFKA_NODE_ID: 0
      KAFKA_PROCESS_ROLES: broker,controller
      KAFKA_LISTENERS: INTERNAL://:9092,EXTERNAL://:9094,CONTROLLER://:9093
      KAFKA_ADVERTISED_LISTENERS: INTERNAL://kafka:9092,EXTERNAL://localhost:${KAFKA_HOST_PORT:-9092}
      KAFKA_CONTROLLER_LISTENER_NAMES: CONTROLLER
      KAFKA_LISTENER_SECURITY_PROTOCOL_MAP: CONTROLLER:PLAINTEXT,INTERNAL:PLAINTEXT,EXTERNAL:PLAINTEXT
      KAFKA_CONTROLLER_QUORUM_VOTERS: 0@kafka:9093
      KAFKA_INTER_BROKER_LISTENER_NAME: INTERNAL
      KAFKA_OFFSETS_TOPIC_REPLICATION_FACTOR: 1
    ports:
      - "${KAFKA_HOST_PORT:-9092}:9094"

  migrate:
    build: .
    command: npx prisma migrate deploy
    depends_on:
      postgres:
        condition: service_healthy

  api:
    build: .
    command: npm run start:dev
    ports:
      - "${API_HOST_PORT:-3000}:3000"
    depends_on:
      migrate:
        condition: service_completed_successfully
      postgres:
        condition: service_healthy
      redis:
        condition: service_started
      kafka:
        condition: service_started

  worker:
    build: .
    command: npm run start:worker
    depends_on:
      migrate:
        condition: service_completed_successfully
      kafka:
        condition: service_started

volumes:
  postgres_data:
  redis_data:
```

Exact Kafka environment variables may change based on the chosen image.

## Environment variables

Create `.env.example`:

```env
NODE_ENV=development
API_PORT=3000
API_PREFIX=/api/v1

DATABASE_URL=postgresql://cheza:cheza@localhost:5432/cheza
REDIS_URL=redis://localhost:6379

KAFKA_BROKERS=localhost:9092
KAFKA_CLIENT_ID=cheza-back
KAFKA_GROUP_ID=cheza-worker
KAFKA_TOPIC_PREFIX=dev

JWT_ACCESS_PRIVATE_KEY=
JWT_ACCESS_PUBLIC_KEY=
JWT_ACCESS_TTL=15m
JWT_REFRESH_TTL=14d
JWT_ISSUER=cheza-back
JWT_AUDIENCE=cheza-clients

REFRESH_COOKIE_NAME=refresh_token
REFRESH_COOKIE_SECURE=false
REFRESH_COOKIE_SAME_SITE=strict

CORS_ORIGINS=http://localhost:3001
RATE_LIMIT_MAX=300
RATE_LIMIT_WINDOW_MS=60000

AUDIT_GENESIS_HASH=
AUDIT_RETENTION_MONTHS=24

DEFAULT_ORGANIZATION_NAME=Cheza
DEFAULT_ORGANIZATION_SLUG=cheza

SUPER_ADMIN_EMAIL=
SUPER_ADMIN_PASSWORD=
SUPER_ADMIN_FIRST_NAME=
SUPER_ADMIN_LAST_NAME=

LOG_LEVEL=debug
SENTRY_DSN=
```

`npm run seed` loads this `.env` file before creating the first Super Admin. It also re-syncs the password of an existing account with `SUPER_ADMIN_EMAIL` when `SUPER_ADMIN_PASSWORD` changes. Restarting the API alone does not change an existing database user; run the seed after changing these values.

Production rules:

- Never commit `.env`.
- Use a secrets manager.
- Generate RSA keys outside the repo.
- Rotate secrets on a schedule.
- Use different credentials per environment.

## Commands

```bash
docker compose up -d
docker compose logs -f api
docker compose down
docker compose down -v

npm install
npx prisma generate
npx prisma migrate dev
npx prisma db seed
npm run start:dev
npm run start:worker
npm test
npm run test:e2e
npm run lint
npm run build
```

Seeding creates the first organization from `DEFAULT_ORGANIZATION_NAME` / `DEFAULT_ORGANIZATION_SLUG`, seeds global and organization-scoped roles/permissions, and creates the first global Super Admin from the `SUPER_ADMIN_*` variables.

## Health checks

```http
GET /api/v1/health/live
GET /api/v1/health/ready
```

Liveness:

```text
process is running
```

Readiness checks:

```text
PostgreSQL reachable
Redis reachable
Kafka reachable where required
required migrations applied
```

## Container image

Use a multi-stage Dockerfile:

```text
build stage:
  install dependencies
  generate Prisma client
  build TypeScript

runtime stage:
  install production dependencies
  copy dist
  copy prisma
  run as non-root user
```

## Production topology

Minimum production:

```text
2 API instances behind load balancer
1-2 worker instances
managed PostgreSQL with replica
managed Redis cluster or sentinel
Kafka cluster with 3 brokers
object storage for employee documents
```

All application instances use the same tenant guard rules. Do not rely on the load balancer or frontend to enforce organization boundaries.

Load balancer requirements:

- TLS termination
- sticky sessions not required because Redis adapter handles sockets
- WebSocket upgrade support
- request timeout long enough for SSE/WebSocket handshake

## Database operations

Before deploy:

```text
1. Take backup
2. Run migrate deploy
3. Verify migration
4. Start new application version
```

Rollback:

```text
1. Stop new version
2. Restore previous version
3. Restore database only if migration was destructive
```

Avoid destructive migrations. Prefer expand-then-contract.

## Backups

| Data | Strategy |
|---|---|
| PostgreSQL | daily full backup, WAL/archive every 5 minutes |
| Redis | not critical; rebuild from DB |
| Kafka | broker retention, plus outbox events in DB |
| Uploaded files | object storage versioning |

Test restore monthly.

## Observability

Collect:

```text
HTTP request duration
error rate
auth failure rate
outbox lag
Kafka consumer lag
DB connection pool usage
Redis latency
WebSocket connection count
queue depth
```

Use structured JSON logs with:

```text
timestamp
level
service
requestId
userId
correlationId
message
```

Never log secrets or full tokens.

## Deployment checklist

```text
[ ] .env not committed
[ ] migrations tested
[ ] seed idempotent
[ ] health checks working
[ ] backups verified
[ ] CORS configured
[ ] TLS enabled
[ ] refresh cookies secure
[ ] Kafka topics created
[ ] DLQ monitoring enabled
[ ] audit retention configured
[ ] first organization created securely
[ ] first global Super Admin created securely
[ ] tenant isolation tests passing
[ ] organization switch audited
[ ] WebSocket rooms tenant-scoped
```
