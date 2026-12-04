# 13 — ChezaScore platform

cheza-back can look up players on the ChezaScore betting platform. Code lives in `src/modules/platform/`.

## How it connects

```text
browser ──> cheza-back ──> ChezaScore platform
            (checks permission,   POST /user/login        -> bearer token
             holds the token)     GET  /user/getAllUsers  -> players
```

- cheza-back signs in with one service account (`POST /user/login` with phone and password) and receives a bearer token.
- The token is kept in Redis under `platform:token` and reused. If it is a JWT, it is kept until one minute before its own expiry; otherwise for `PLATFORM_API_TOKEN_TTL_SECONDS`.
- When the platform answers `401`, cheza-back signs in again and retries the request once.
- The password and the token stay on the server. They are never sent to the browser and never written to the logs.

## Configuration

| Variable | Meaning |
|---|---|
| `PLATFORM_API_URL` | Base URL including the API prefix, for example `https://example.com/api/v1` |
| `PLATFORM_API_PHONE` | Phone number of the service account |
| `PLATFORM_API_PASSWORD` | Password of the service account |
| `PLATFORM_API_TIMEOUT_MS` | Per-request timeout, default `10000` |
| `PLATFORM_API_TOKEN_TTL_SECONDS` | Token lifetime when the token is not a JWT, default `600` |

Use a dedicated platform account with only the access needed to look up users. If any of the first three variables is empty, lookups return `503 PLATFORM_NOT_CONFIGURED` and nothing is sent.

## Endpoints

All require `player:read`, which `TELEMARKETER` has by default.

| cheza-back endpoint | Platform call | Returns |
|---|---|---|
| `GET /players/by-phone?phone=` | `getAllUsers?search=<phone>` | The player with that phone number |
| `GET /players/referrals/:code/owner` | `getAllUsers?referralCode=<code>` | The player who owns the code |
| `GET /players/referrals/:code/signups` | `getAllUsers?search=<code>&page=&limit=` | Everyone who signed up with the code |

The platform's reply is returned unchanged inside `data`. Listing every platform user is deliberately not exposed.

Every lookup writes a `player.lookup` audit entry. Phone numbers are not recorded in it.

## Errors

| Status | Code | Meaning |
|---|---|---|
| 503 | `PLATFORM_NOT_CONFIGURED` | The three connection variables are not all set |
| 502 | `PLATFORM_LOGIN_FAILED` | The platform rejected the service account, or returned no token |
| 502 | `PLATFORM_UNAVAILABLE` | The platform timed out, errored, or returned something that is not JSON |

## What the platform returns

Confirmed against the live API with a `support` account:

- `getAllUsers` replies `{ status, page, limit, total, totalPages, users: [...] }`. Each user has `_id`, `phone` (as `07…`), `username`, `referralCode`, `createdAt`, `accountStatus`, `referralsCount`, `wallet.balance`, and `referredBy`/`referredByCode` when referred. `search` matches a whole phone number in any format (`07…`, `254…`, `7…`), never part of one.
- `GET /wallet/getAllTransactions?page=&limit=` returns every transaction, newest first, at most 100 per page: `phone`, `type` (`deposit`, …), `amount`, `status` (`pending`, `success`), `credited`, `createdAt`, `userID`. It ignores `search`, `phone`, `userID`, `type`, `status` and date filters.
- `/admin/*` needs an `admin` role; `/payments` needs an API key and signature. Neither is used.

Lead tracking builds on these two calls; see [14-telemarketing.md](14-telemarketing.md).

## Not built yet

- Per-organization platform accounts. One service account serves every organization.
