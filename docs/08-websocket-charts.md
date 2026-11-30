# 08 — WebSocket Charts

## Goal

Push realtime login/security dashboard updates to authorized frontend clients without repeatedly polling heavy reports.

## Confirmed scope

- Multi-company from day one: every room and payload is tenant-scoped.
- Version 1 charts: **login/security only**.
- Version 1 employee scope: profiles + departments only.
- Audit access: Super Admin sees all; other roles see their own category within their organization.
- Refresh token delivery: httpOnly cookie; the WebSocket uses the short-lived access token.

Future finance, telemarketing, support, and tech chart channels are listed as extensions but are **not** part of v1.

## Transport

Use Socket.IO over WebSockets with polling fallback.

Namespace:

```text
/realtime
```

Connection:

```js
import { io } from 'socket.io-client';

const socket = io('https://api.example.com/realtime', {
  auth: { token: accessToken },
  transports: ['websocket', 'polling'],
});
```

## Handshake validation

Gateway flow:

```text
1. Read access token from handshake auth
2. Verify JWT signature and expiry
3. Check Redis access-token denylist
4. Load session and confirm it is ACTIVE
5. Confirm user is a member of token organizationId
6. Resolve effective permissions for that organization
7. Check token permVer
8. Accept connection or emit auth_error
9. Store socket userId, sessionId, and organizationId in Redis
```

If the token expires, the client refreshes through the httpOnly cookie and reconnects:

```js
socket.on('connect_error', async (error) => {
  if (error.message === 'TOKEN_EXPIRED') {
    await fetch('/api/v1/auth/refresh', {
      method: 'POST',
      credentials: 'include',
    });

    const newToken = await fetchAccessTokenFromAppState();
    socket.auth = { token: newToken };
    socket.connect();
  }
});
```

## Logical channels and tenant rooms

The client subscribes to a logical channel. The server prefixes it with the active organization from the JWT so a client can never request another organization's room.

```text
internal room = org:<organizationId>:<logicalChannel>
```

### Version 1 channels

| Logical channel | Internal room | Required permission | Enabled |
|---|---|---|---|
| `dashboard:security` | `org:<id>:dashboard:security` | `auth:report:read` | Yes |
| `audit:live` | `org:<id>:audit:live` | `audit:read` or scoped category permission | Yes |
| `user:<userId>` | `org:<id>:user:<userId>` | self or `user:read` | Yes |

### Future channels — not in v1

| Logical channel | Required permission |
|---|---|
| `dashboard:finance` | `finance:report:read` |
| `dashboard:telemarketing` | `telemarketing:report:read` |
| `dashboard:support` | `support:report:read` |
| `dashboard:tech` | `tech:report:read` |

A subscription to a disabled channel returns:

```json
{
  "error": {
    "code": "CHANNEL_NOT_ENABLED",
    "message": "This channel is not enabled in the current deployment"
  }
}
```

## Subscribe/unsubscribe events

Client to server:

```js
socket.emit('subscribe', { channel: 'dashboard:security' });
socket.emit('unsubscribe', { channel: 'dashboard:security' });
```

Server to client:

```js
socket.on('subscribed', ({ channel }) => {});
socket.on('subscription_error', ({ channel, code }) => {});
```

The server ignores any client-supplied `organizationId`.

## Server-to-client chart events

```text
metric.updated
chart.snapshot
audit.created
presence.updated
organization_switched
```

### `metric.updated`

```json
{
  "organizationId": "org-uuid",
  "metricKey": "login_failures_today",
  "dimension": "today",
  "value": 17,
  "delta": 2,
  "bucketAt": "2026-11-30T10:00:00Z"
}
```

### `chart.snapshot`

Sent immediately after subscription so the frontend does not wait for the next event:

```json
{
  "organizationId": "org-uuid",
  "chart": "security-overview",
  "data": {
    "organizationId": "org-uuid",
    "generatedAt": "2026-11-30T10:00:00Z",
    "requestedBy": "user-uuid",
    "metrics": {
      "activeUsersToday": 42,
      "loginFailuresToday": 17,
      "refreshReuseDetectedToday": 0,
      "loginsByHour": [
        {
          "bucketAt": "2026-11-30T09:00:00.000Z",
          "value": 12
        }
      ]
    }
  }
}
```

### `audit.created`

Only non-sensitive summaries are sent, and only to authorized roles:

```json
{
  "organizationId": "org-uuid",
  "id": "audit-uuid",
  "action": "permission.granted",
  "category": "permission",
  "occurredAt": "2026-11-30T10:00:00Z",
  "actor": "Admin User"
}
```

Global Super Admin can receive cross-organization audit summaries only on explicitly subscribed global rooms. Normal roles receive only their active organization and their allowed categories.

## Data flow

```text
Auth API write
  -> outbox_events with organization_id
  -> auth.events
  -> analytics consumer
  -> analytics_snapshots by organization
  -> analytics.events.metric_updated
  -> realtime gateway
  -> org:<organizationId>:dashboard:security
```

Do not query raw users/sessions tables from the WebSocket gateway for every client.

## Version 1 metrics

```text
active_users_today
logins_by_hour
login_failures_today
refresh_reuse_detected_today
sessions_active_by_organization   // global Super Admin only
```

No payroll, lead, call, ticket, or asset metrics are sent in v1.

## Organization switching

When a user switches organization through:

```http
POST /api/v1/auth/switch-organization
```

the gateway:

```text
1. Emits organization_switched to the current socket
2. Removes the socket from old organization rooms
3. Requires new access token with the new organizationId
4. Revalidates permissions for the new organization
5. Client resubscribes to logical channels
```

Event:

```json
{
  "event": "organization_switched",
  "organizationId": "new-org-uuid",
  "requiresReconnect": true
}
```

## Redis adapter

Use `@socket.io/redis-adapter` so multiple API instances can broadcast to all connected clients.

Redis keys:

```text
ws:user:<userId>:sockets
ws:presence:<organizationId>:<userId>
ws:room:org:<organizationId>:<channel>:count
```

## Scaling rules

- One gateway can handle many sockets; use Redis adapter across instances.
- Batch metric updates over short windows, e.g. 1–5 seconds.
- Send deltas instead of full datasets when possible.
- Cap payload size.
- Disconnect idle unauthenticated sockets quickly.
- Use backpressure handling for slow clients.

## Security

- TLS required in production.
- JWT validated on handshake.
- Access token denylist checked.
- Channel names validated against an allowlist.
- Organization comes only from JWT, never from client input.
- Per-channel permission checks.
- Permission changes invalidate active subscriptions.
- Session revocation disconnects sockets.
- No cross-organization payloads.
- No raw employee records, tokens, or secrets in socket payloads.
- Rate-limit subscribe/unsubscribe events.

## HTTP fallback

Realtime events are an enhancement, not the only data source.

```http
GET /api/v1/analytics/overview
GET /api/v1/analytics/security
```

Frontend flow:

```text
1. Load snapshot over HTTP
2. Connect WebSocket with access token
3. Subscribe to dashboard:security or audit:live
4. Apply metric.updated / audit.created events
5. Fall back to HTTP polling if socket unavailable
```

## Testing

Test:

```text
valid token connection
expired token rejection
revoked session rejection
membership removed from organization
cross-organization room request denied
unauthorized channel subscription
permission revocation disconnect/unsubscribe
organization switch resubscription
snapshot delivery
metric delta delivery
multi-instance broadcast via Redis adapter
```
