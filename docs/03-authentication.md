# 03 — Authentication

## Goal

Provide secure login for all users with short-lived access tokens, rotating refresh tokens, session revocation, and auditability.

## Token types

### Access token

- Format: JWT, signed with `RS256`
- Lifetime: **15 minutes**
- Sent as: `Authorization: Bearer <token>`
- Stored by frontend: memory only
- Used for: REST and WebSocket authentication

Claims:

```json
{
  "sub": "user-uuid",
  "sid": "session-uuid",
  "orgId": "organization-uuid",
  "roles": ["FINANCE"],
  "permVer": 3,
  "jti": "access-token-uuid",
  "iat": 1764480000,
  "exp": 1764480900
}
```

Access tokens contain role hints only. Permissions are resolved server-side using Redis cache and PostgreSQL.

### Refresh token

- Format: opaque random token, at least 32 bytes
- Lifetime: **14 days**
- Stored by frontend: `httpOnly`, `Secure`, `SameSite=Strict` cookie preferred
- Stored in database: SHA-256 hash only
- Used for: obtaining a new access token

Never store raw refresh tokens in logs, analytics, or error messages.

## Login flow

```text
1. Client POST /auth/login with email and password
2. Validate input and apply rate limit
3. Find user; run password verification with Argon2id
4. If locked or suspended, audit failure and reject
5. Resolve the user's organization memberships
6. Use the default/last organization or require organization selection
7. Create sessions row with active `organization_id`
8. Create refresh_tokens row with token_hash and family_id
9. Sign access token including `orgId`
10. Set httpOnly refresh cookie and return access token
11. Write audit.auth.login_success with organization_id
```

Failed login:

- Increment `failed_login_attempts`
- Lock after configured threshold, e.g. 5 attempts for 15 minutes
- Write `auth.login_failed` with reason but no password

## Refresh flow

```text
1. Client POST /auth/refresh
2. Read refresh cookie
3. Hash token and find refresh_tokens row
4. Reject expired, revoked, or unknown tokens
5. Check session status
6. Preserve the session's active organization_id
7. Mark old token revoked and set replaced_by
8. Issue new access token with the same orgId and new refresh token in same family
9. Set new cookie and return new access token
10. Write audit.auth.refreshed with organization_id
```

### Refresh reuse detection

If a revoked token is presented again:

```text
1. Revoke the entire token family
2. Revoke the session
3. Add current access token jti to Redis denylist until expiry
4. Write audit.auth.refresh_reuse_detected
5. Return 401
```

This limits stolen-token replay.

## Organization switching

```http
POST /api/v1/auth/switch-organization
```

```text
1. Verify access token and session
2. Confirm membership is ACTIVE in target organization
3. Update session active organization_id
4. Increment permission version
5. Sign a new access token with the new orgId
6. Keep the same refresh cookie but bind it to the updated session
7. Delete old permission cache keys
8. Write audit.auth.organization_switched
```

Clients must replace their access token and reconnect/resubscribe WebSockets after switching. Client-supplied organization ids on normal API calls are ignored.

## Logout flows

### Single logout

```http
POST /api/v1/auth/logout
```

```text
1. Revoke current session
2. Revoke all refresh tokens in session
3. Add access token jti to Redis denylist until exp
4. Clear refresh cookie
5. Write audit.auth.logout
```

### Logout all sessions

```http
POST /api/v1/auth/logout-all
```

```text
1. Revoke all ACTIVE sessions for user
2. Revoke all refresh tokens
3. Increment permission version
4. Write audit.auth.logout_all
```

## Password change

```http
POST /api/v1/auth/change-password
```

Requires current password and new password.

```text
1. Verify current password
2. Enforce password policy
3. Hash new password with Argon2id
4. Revoke all sessions except current
5. Rotate current refresh token
6. Set must_change_password = false
7. Write audit.auth.password_changed
```

Admin-initiated password reset should write:

```text
auth.password_reset_requested
auth.password_reset_completed
```

## Permission version invalidation

When permissions or roles change for a user:

```text
1. Increment users.permission_ver or sessions.permission_ver
2. Delete Redis permission cache key
3. New access token includes updated permVer
4. Existing token with old permVer is denied for protected routes
```

Recommended Redis keys:

```text
auth:denied:jti:<jti>
auth:user:permver:<userId>:<orgId>
auth:user:perms:<userId>:<orgId>
auth:login:attempts:<userId>
auth:login:ip:<ip>
auth:org:memberships:<userId>
```

## Password policy

Minimum:

```text
length >= 12
at least one uppercase letter
at least one lowercase letter
at least one digit
at least one symbol
not equal to email or employee number
not in previous 5 passwords
```

Use a password history table if the last-password rule is enforced.

## Auth endpoints

| Method | Endpoint | Description |
|---|---|---|
| POST | `/api/v1/auth/login` | Login. Replies with tokens, or with `twoStep` when a code was emailed |
| POST | `/api/v1/auth/login/verify` | Second step: `challengeId` and the six-digit `code`; replies with tokens |
| POST | `/api/v1/auth/login/resend` | Emails a new code for the same `challengeId` |
| POST | `/api/v1/auth/refresh` | Rotate refresh token |
| POST | `/api/v1/auth/logout` | Logout current session |
| POST | `/api/v1/auth/logout-all` | Logout all sessions |
| POST | `/api/v1/auth/change-password` | Change own password |
| POST | `/api/v1/auth/switch-organization` | Change active organization |
| GET | `/api/v1/auth/me` | Current user, active org, and effective permissions |
| GET | `/api/v1/auth/organizations` | Organizations available to current user |
| POST | `/api/v1/auth/reset/request` | Future reset request |
| POST | `/api/v1/auth/reset/confirm` | Future reset confirm |

## Error responses

Use generic messages for login failures:

```json
{
  "error": {
    "code": "INVALID_CREDENTIALS",
    "message": "Invalid email or password",
    "requestId": "uuid"
  }
}
```

Do not reveal whether an email exists.

## Audit events

```text
auth.login_success
auth.login_failed
auth.refreshed
auth.refresh_reuse_detected
auth.logout
auth.logout_all
auth.password_changed
auth.password_reset_requested
auth.password_reset_completed
auth.access_denied
auth.organization_switched
auth.cross_organization_denied
```

## WebSocket authentication

WebSocket handshake uses the access token:

```text
wss://api.example.com/realtime?token=<access-token>
```

Or via Socket.IO auth payload:

```js
io(url, { auth: { token: accessToken } })
```

The gateway verifies signature, expiry, session status, denylist, organization membership, and effective permissions for that organization before accepting subscriptions. Rooms are always prefixed with `org:<organizationId>:`; client-supplied organization ids are ignored.

## Two-step sign-in (code by email)

A person who has the `auth:two_step` permission must type a six-digit code from their email after their password. Code: `two-step.service.ts`.

1. `POST /auth/login` with a correct password replies `{ twoStep: { challengeId, sentTo, expiresInSeconds } }` instead of tokens. No session, cookie or token exists yet. `sentTo` is the address mostly hidden (`j•••@gmail.com`).
2. `POST /auth/login/verify` with `challengeId` and `code` finishes the sign-in exactly as a normal login does (audit `auth.login_success`, method `password_email_code`).
3. `POST /auth/login/resend` sends a fresh code; the old one stops working.

Rules:

- The code works once, for 10 minutes. Only its hash is kept, in Redis under `auth:two-step:<challengeId>`.
- Five wrong codes end the sign-in (`401 TWO_STEP_EXPIRED`); a wrong one before that is `401 TWO_STEP_CODE_INVALID`. Both are audited as `auth.login_failed`.
- A new code can be asked for after 30 seconds, three times at most (`429 TWO_STEP_RESEND_TOO_SOON`).
- If the email cannot be sent the sign-in fails with `503 TWO_STEP_SEND_FAILED`; nobody gets in without the code.
- The Super Admin is never asked, although that role holds every permission: a failing email service must not lock out the one account that can fix things.
- When no email service is configured (`EMAIL_API_KEY` empty) the step is skipped for everyone.
- No role has the permission by default. Grant it to a role or to one person on the permissions page; it applies from their next sign-in.
