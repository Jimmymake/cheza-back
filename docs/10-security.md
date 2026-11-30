# 10 — Security

## Goal

Define the baseline security controls for the Cheza backend.

Security is not a final phase. These controls must be included from the first implementation.

## Security principles

1. Least privilege by default.
2. PostgreSQL is authoritative.
3. Every sensitive action is audited.
4. Secrets never enter source control or logs.
5. Users only see data allowed by effective permissions.
6. All client input is validated.
7. Deny by default.

## Authentication controls

- Argon2id password hashing with unique salt per user.
- Access tokens signed with RSA private key and include active `organizationId`.
- Access token lifetime: 15 minutes.
- Refresh tokens are opaque, random, hashed before storage, rotated, and delivered via httpOnly cookie.
- Refresh reuse revokes the token family.
- Organization switching requires an ACTIVE membership and is audited.
- Logout revokes session and denylists access token until expiry.
- Password change revokes other sessions.
- Failed login attempts are rate-limited.
- Suspended/inactive users cannot log in.
- Login errors do not reveal whether an email exists.

## Authorization controls

- Central `RequirePermissions` guard.
- WebSocket subscriptions use the same permission resolver.
- SUPER_ADMIN bypass is audited.
- Direct user DENY overrides role and direct GRANT for non-super admins.
- At least one active global Super Admin must remain.
- Roles are global or organization-scoped; effective permissions are resolved per `(user, organization)`.
- Permission changes increment permission version and invalidate caches.
- Denied sensitive access is audit-logged.

## Tenant isolation controls

- Every JWT has an active `organizationId`.
- Every business query includes the active organization id.
- Users can access only organizations where they have an ACTIVE `organization_users` membership.
- Global Super Admin is the only identity allowed to span organizations, and every cross-organization action is audited.
- Cache keys, Kafka event keys, audit logs, analytics snapshots, and WebSocket rooms include organization id.
- Client-supplied organization ids are never trusted; switching organizations uses a dedicated audited endpoint.
- Automated tests must assert that user A in organization A cannot read, update, export, subscribe to, or receive events from organization B.
- Optional PostgreSQL Row Level Security can be added as defense in depth after the application-level tenant guard is stable.

## Input validation

- DTO validation with `class-validator`.
- Reject unknown fields.
- Validate UUIDs, dates, enums, and numeric ranges.
- Allowlist sort fields and filter fields.
- Limit pagination to 100 records.
- Validate file MIME type, extension, and size.
- Sanitize file names before storage.

## Injection prevention

- Use Prisma parameterized queries.
- Avoid raw SQL interpolation.
- If raw SQL is required, use tagged templates and allowlisted identifiers.
- Do not pass user input into column names, table names, or sort direction unchecked.

## Data protection

| Data | Control |
|---|---|
| Passwords | Argon2id hashes only |
| Refresh tokens | SHA-256 hash in database |
| Employee documents | private object storage, signed URLs |
| Salary data | permission-gated, audited on view/export |
| National ID / bank data | encrypt or store only if required |
| Audit logs | append-only, hash-chained |
| Backups | encrypted at rest |

Never place secrets in:

```text
logs
error messages
Kafka payloads
audit metadata
analytics snapshots
WebSocket events
frontend responses
```

## Password policy

```text
minimum 12 characters
uppercase letter
lowercase letter
digit
symbol
not equal to email or employee number
not one of previous 5 passwords
```

Temporary passwords must be changed on first login.

## Rate limits

```text
login: 5 / 15 min / IP + email
refresh: 30 / hour / session
password change: 5 / hour / user
forgot password: 3 / hour / email
audit export: 5 / hour / user
general API: 300 / min / user
websocket subscribe: 60 / min / socket
```

Use Redis for distributed rate limiting.

## HTTP hardening

Use Helmet with:

```text
Content-Security-Policy where applicable
X-Content-Type-Options: nosniff
X-Frame-Options: DENY
Referrer-Policy: no-referrer
Strict-Transport-Security in production
```

CORS:

```text
allowlist origins only
credentials enabled only for known frontend origins
no wildcard origin with credentials
```

## WebSocket security

- TLS required.
- JWT validated on handshake.
- Access token denylist checked.
- Channel allowlist.
- Per-channel permission checks.
- No client-provided identity.
- Recheck permissions on subscribe.
- Disconnect sockets when sessions are revoked.
- Rate-limit subscription events.

## File upload security

- Authenticate and authorize upload.
- Validate MIME type and extension.
- Enforce max size, e.g. 10 MB.
- Store outside public web root.
- Generate random object keys.
- Scan for malware if available.
- Serve via short-lived signed URLs.
- Audit view, upload, and delete.

## Kafka security

Production:

```text
TLS between clients and brokers
SASL authentication
ACLs per service identity
no plaintext listeners exposed publicly
```

Event payloads must not contain:

```text
passwords
tokens
full salary records
national IDs
bank details
```

Use identifiers and minimal payloads.

## Redis security

- Require password/ACL.
- Bind to private network.
- Do not expose publicly.
- Use TLS in production if supported.
- Set maxmemory policy carefully.
- Do not store raw refresh tokens.

## Logging and monitoring

Log security events:

```text
login failures
refresh reuse
permission changes
role changes
password changes
organization switches
cross-organization access attempts
audit exports
bulk data exports
access denials
hash chain failures
```

Alert on:

```text
login failure spike
refresh reuse detected
new SUPER_ADMIN grant
last SUPER_ADMIN removal attempt
audit log access anomaly
outbox publish failures
consumer lag growth
```

## Dependency management

```text
npm audit in CI
Dependabot or Renovate enabled
pin lockfile
review major upgrades
scan container images
```

## CI/CD security

```text
no secrets in build args
no production secrets in test environments
migrations reviewed before deploy
lint and tests required before merge
container runs as non-root user
read-only filesystem where possible
```

## Incident response

If compromise is suspected:

```text
1. Revoke affected sessions and token families
2. Disable affected accounts
3. Preserve audit logs and application logs with organization_id
4. Identify affected organizations and records from audit_logs
5. Check for cross-organization access attempts
6. Rotate JWT signing keys and secrets
7. Patch vulnerability
8. Force password resets where needed
9. Document incident and remediation
```

## Pre-launch checklist

```text
[ ] Argon2id password hashing
[ ] JWT keys generated securely
[ ] JWT includes active organizationId
[ ] Refresh token rotation implemented
[ ] Refresh token delivered via httpOnly cookie
[ ] Refresh reuse detection implemented
[ ] RBAC guard on all protected endpoints
[ ] Organization membership guard on all protected endpoints
[ ] Tenant isolation tests passing
[ ] Organization switch audited
[ ] WebSocket rooms tenant-scoped
[ ] WebSocket channel authorization
[ ] Audit logging on sensitive actions with organization_id
[ ] Audit hash verification job
[ ] Scoped audit visibility enforced
[ ] Rate limits enabled
[ ] CORS allowlist configured
[ ] Helmet enabled
[ ] Secrets stored in secret manager
[ ] Database backups encrypted
[ ] Kafka/Redis private
[ ] File uploads private and signed
[ ] Dependency scanning enabled
[ ] Security logs monitored
```
