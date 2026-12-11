# 14 — Telemarketing: phone numbers and calls

The Lead Telemarketer uploads phone numbers and hands them to telemarketers. A telemarketer rings each number on their own phone and records how the call went. Code lives in `src/modules/leads/`.

## Flow

1. **Upload.** The lead uploads an Excel or CSV file. The browser reads the file and sends the rows to `POST /leads/import`.
2. **Assign.** The lead gives numbers to a telemarketer, either the ones ticked in the table or a chosen amount from the unassigned pool.
3. **Call and report.** The telemarketer sees only their own numbers, calls one, and saves a report: an outcome, notes, and a date when the outcome is "call back".
4. **Watch.** A report starts a 30-day window (`tracking_until`). A registration or deposit on the ChezaScore platform inside that window counts for the telemarketer (`credited_to_id`).

## Data

| Table | Holds |
|---|---|
| `leads` | One row per phone number per organization, who it is assigned to, the last call, and the registration/deposit state |
| `lead_calls` | One row per call report |
| `lead_assignments` | Every hand-over of a number, so a moved number keeps its story |

Phone numbers are stored as digits with the country code (`254712345678`). `0712 345 678`, `+254712345678` and `712345678` (Excel drops the leading zero) all become that. See `phone.util.ts`.

A removed number is soft-deleted. Uploading it again brings it back with its call history.

## Endpoints

| Endpoint | Permission | Does |
|---|---|---|
| `GET /leads` | `lead:read` | Paged list. Filters: `assignedTo` (user id or `unassigned`), `stage` (`not_called`, `called`, `callback`, `registered`, `deposited`), `search` (part of a number), `assignedOn` (`2026-12-09`: only numbers given to their telemarketer on that East Africa day) |
| `GET /leads/days` | `lead:read` | For the calendar above the list: each day of `month` (`2026-12`, the current month when left out) on which numbers were given out, with `total` and `notCalled`. A telemarketer gets their own days; the lead gets everyone's, or one person's with `assignedTo` |
| `GET /leads/summary` | `lead:read` | Counts for the numbers the caller may see, with how the last call to each went (`outcomes`). The lead can add `assignedTo=<user id>` for one telemarketer's results |
| `GET /leads/ids` | `lead:assign` | `take` plus the list filters. The ids of the first `take` numbers of that list, so the lead can tick 50 or 140 in a row |
| `GET /leads/team` | `lead:read:all` | Every telemarketer with assigned, not called, calls, registered, deposited |
| `POST /leads/delete` | `lead:delete:all` | Removes many numbers at once: `leadIds` (up to 2,000), or `all: true` for every number in the company. Same soft removal as deleting one: a number uploaded again comes back with its history. One `lead.bulk_deleted` audit entry with the count. Only the Super Admin has this by default |
| `GET /leads/schedule` | `lead:assign` | The hand-out settings, `today` (East Africa Time, for the calendar), the last run, the size of the unassigned pool and the number of active telemarketers |
| `PUT /leads/schedule` | `lead:assign` | Sets the daily hand-out: `enabled`, `perPerson` (1–500), `time` (`08:00`, East Africa Time), `dates` (the days to hand out on, each a real date such as `2026-12-15`, East Africa Time; only days of the current month, today or later, never a Sunday: `400 HAND_OUT_DATE_INVALID`; a passed day already saved may stay; at least one day still to come when `enabled`), `mode` (`ADD` gives everyone `perPerson` new numbers; `TOP_UP` fills each person back up to `perPerson` uncalled numbers) |
| `GET /leads/performance` | `telemarketing:report:read` | Work over a period (`from`, `to` as `2026-12-04`, East Africa Time; last 30 days when left out, one year at most): team `totals`, a row per day (`days`), Monday-to-Sunday `weeks`, and each telemarketer's calls, numbers reached, days with calls, interested, registered and deposited (`people`) |
| `GET /leads/performance/:userId` | `telemarketing:report:read` | The same for one person, plus how their calls went (`outcomes`) |
| `POST /leads/import` | `lead:create` | `{ leads: [{ phone, name? }], assignToUserId? }`, at most `LEADS_MAX_IMPORT_ROWS` rows (`.env`, default 5000, never more than 20000; `400 IMPORT_TOO_LARGE` beyond it). Returns `{ added, duplicates, invalid }` |
| `GET /leads/import/limit` | `lead:create` | `{ maxRows }`: the limit above, so the upload screen can say it |
| `POST /leads/assign` | `lead:assign` | `{ leadIds, userId }` or `{ takeUnassigned, userId }`. `userId: null` moves numbers back to the pool |
| `GET /leads/:id` | `lead:read` | One number with its call reports and hand-overs |
| `POST /leads/:id/calls` | `call:create` | `{ outcome, notes?, callbackAt? }`. `callbackAt` is required for `CALL_BACK`. Only the telemarketer the number is assigned to may report; the lead hands numbers out and reads the reports |
| `DELETE /leads/:id` | `lead:delete` | Soft-deletes the number |

Without `lead:read:all` a user only ever sees and reports on numbers assigned to them; another person's number answers `404`. Their summary counts only their own numbers, the team table is closed to them, a number's hand-over history is left out, and the audit log shows them only their own entries. Only the Lead Telemarketer and Super Admin see how other telemarketers are doing.

A Lead Telemarketer is never given numbers and is not listed in the team: numbers can only be handed to people with the Telemarketer role who are not also a lead.

Outcomes: `INTERESTED`, `NOT_INTERESTED`, `CALL_BACK`, `NO_ANSWER`, `UNREACHABLE`, `WRONG_NUMBER`, `ALREADY_REGISTERED`. `ALREADY_REGISTERED` can no longer be reported (`400 OUTCOME_NOT_ALLOWED`); it remains only on older reports. A caller never says who is registered: straight after every call report the number is looked up on ChezaScore, and a player from before the call is marked already registered (no credit, no window). If the platform cannot be reached then, the regular check does it within minutes.

Who can be given numbers: anyone holding `TELEMARKETER` or `TELEMARKETER_LEAD` in the organization. Only the lead (and Super Admin) has `lead:create`, `lead:assign`, `lead:delete` and `lead:read:all`.

## ChezaScore tracking

`lead-tracking.service.ts` checks the platform every 5 minutes. It runs in whichever process loads it (the API and the worker both do); a Redis lock keeps two from running at once. It does nothing while the `PLATFORM_API_*` settings are empty.

**Registration.** A number is looked up with `GET /user/getAllUsers?search=<phone>`; the player's `createdAt` is the registration date.

**The sign-up link comes first.** Each run starts with the telemarketers' own ChezaScore links (see Sign-up links): every player who registered through a link is read, with their number, into `referral_signups`. Any number on the leads list that belongs to such a player is marked registered at the player's sign-up time, credited to the owner of the link and flagged `via_referral = true`, whether or not it was ever called and whoever it is assigned to. Its window runs 30 days from the sign-up, and deposits count from the sign-up instead of from the first call (the run that finds the player reads transactions back to that sign-up). A registration already credited to another telemarketer is left as it is. Only after that are the remaining numbers looked up one by one, as below; that is the fallback for telemarketers without a link and for players who registered without one.

| Case | Result |
|---|---|
| No player | Only `platform_checked_at` is updated |
| Player created before the first call, or the number was never called | `already_registered = true`, no credit, the window is closed |
| Player created after a call and inside the window | `registered_at` is set and `credited_to_id` is the telemarketer who made the last call before the sign-up |

Every uploaded number is looked up once, which is how numbers that are already players get marked. A called number that has not registered is looked up again every 3 hours until its window ends. At most 150 lookups per run, 5 at a time.

**Deposits.** The platform has no "deposits for this number" call for our account: `GET /wallet/getAllTransactions` returns every transaction, newest first, 100 per page, and ignores filters. So each run reads the newest pages back to where the previous run stopped (kept in Redis, with a 2-hour overlap because a deposit is `pending` before it is `success`) and matches successful deposits by phone against watched numbers. A deposit counts when it falls between the first call and the end of the window and the player is not an already-registered one. The very first run reads back to the oldest call still inside its window, at most 150 pages.

| Endpoint | Permission | Does |
|---|---|---|
| `GET /leads/tracking` | `lead:read:all` | `{ configured, lastRunAt }` |
| `POST /leads/tracking/run` | `lead:read:all` | Runs a check now and returns what it found |

Limits: status is up to 5 minutes behind; if Redis loses the stop point, the next run re-reads from the oldest open call; deposits by already-registered players are not counted.

## Not built yet

- Campaigns and telemarketing reports.

## Players are never handed out to Acquisition

Since the teams were added (see **Teams** below) a registered number belongs to Conversion or Retention and is only given to that team's people. For Acquisition the earlier rules still hold:

- Taking numbers from the pool (`POST /leads/assign` with `takeUnassigned`, and the daily hand-out) skips registered numbers, and hands out numbers ChezaScore has already been asked about before ones it has not (`POOL_ORDER`).
- Assigning chosen numbers to a person skips any that are registered; moving numbers back to the pool is always allowed.
- An upload may still assign new numbers straight away, before they have been checked. When the check then finds a player whom nobody has rung yet, the number is marked already registered **and taken off that telemarketer's list**. Up to 300 numbers are looked up every five minutes, never-checked ones first.
- `unassigned` in `GET /leads/summary` and in the hand-out settings counts only numbers that can be handed out.

## Deposit amounts

Besides the date of the first deposit, the amount of every successful deposit a credited player makes from that first deposit until the end of the watching window is kept in `lead_deposits`, one row per platform transaction id so nothing is counted twice. Sums come back as `depositAmount` (a string such as `"1500.00"`): per number on `GET /leads` and `GET /leads/:id`, for the caller's scope on `GET /leads/summary`, per telemarketer on `GET /leads/team`, and for the period on the performance endpoints. Players who were registered before the call are not counted.

The first run after this was added reads back to the earliest number already marked as deposited, as far as one run reaches (about 15,000 transactions), to fill in amounts for those. Anything older stays "Not recorded".

## Daily hand-out

`LeadScheduleService` checks every five minutes. Days of the week are no longer used: a schedule saved the old way hands nothing out until days are ticked in the calendar. When the schedule is on, today is one of the chosen dates, the time has passed and nothing has run today, every active telemarketer is given numbers from the unassigned pool, oldest first. Each team has its own schedule (`?team=ACQUISITION|CONVERSION|RETENTION` on `GET`/`PUT /leads/schedule`, stored in `organizations.settings.leadSchedules[team]`; the old `leadSchedule` is read as Acquisition's) and only that team's people and numbers take part. A short pool is shared evenly. Each hand-out writes hand-over history and a `lead.assigned` audit entry (`scheduled: true`) in the name of whoever last saved the schedule. The settings live in `organizations.settings.leadSchedule`; a Redis lock stops two processes running it together. Turning it on after today's time has passed hands out within five minutes.

## Sign-up links

Each person can save their own ChezaScore sign-up links (`…/register?ref=CODE`), on their Profile page: one link, or up to 10 with the `referral:multiple` permission (`403 REFERRAL_ONE_LINK_ONLY` without it; no role has it by default, the Super Admin always does). Every link is counted on its own and the person's results are the sum. Code: `referrals.service.ts`, `referrals.controller.ts`.

| Endpoint | Permission | What it does |
|---|---|---|
| `GET /referrals/me` | `referral:read` | The caller's `links` (each with `id`, `code`, `url` and its own `stats`) and the summed `stats` |
| `POST /referrals/me` | `referral:read` | Adds a link (`link`: the whole URL or just the code); the links already saved stay. The code must exist on ChezaScore (`REFERRAL_CODE_NOT_FOUND`), not be used by a colleague (`REFERRAL_CODE_TAKEN`) and not be saved already (`REFERRAL_LINK_EXISTS`); at most 10 per person (`REFERRAL_LINK_LIMIT`). `PUT` does the same, for older clients |
| `DELETE /referrals/me/:id` | `referral:read` | Removes one of the caller's links and its sign-up and money counts. Numbers on the leads list already marked through it stay marked |
| `GET /referrals` | `referral:read:all` | Company totals and one row per person, all their links added up (`codes` lists them) |

Results are `signups`, `depositors` (referred players with at least one deposit), `deposits`, `depositCount`, `withdrawals`, `withdrawalCount`; money is a string summed by the server.

How it is counted, inside the lead-tracking run every few minutes:

- **Sign-ups**: `getAllUsers?search=<code>` is read for each link at most every ten minutes; players whose `referredByCode` is the code are kept in `referral_signups` by platform id only (no phone number or name).
- **Money from before the link was saved**: the usual reading only goes back two hours, so a link saved today would show sign-ups but none of their earlier deposits. A link therefore starts with `history_read_at` empty, and each tracking run reads up to 100 more pages of older transactions (place kept in Redis under `leads:tracking:history`) until it reaches the earliest sign-up of the links still waiting; then `history_read_at` is set and the past is not read again. With the whole history (about 2,700 pages) that takes roughly two and a half hours. Adding another link meanwhile starts the reading again from the newest page. `GET /referrals/me` shows `historyRead: false` on a link until it is done.
- **Money**: the same transaction pages lead tracking reads are checked for successful `deposit` and `withdrawal` rows whose `userID` is a referred player. Each is stored once in `referral_transactions` by the platform's transaction id, so re-reading never counts twice.
- Transactions are only seen from about when the link is added: the platform cannot be asked for one player's history, and the whole feed is too long to read back.

Seeded access: Telemarketers have `referral:read`; Lead Telemarketers have both; Finance has `referral:read:all`. `REFERRAL_LINK_BASE` sets where the link points.

## Teams

Telemarketers has three child departments: **Acquisition**, **Conversion** and **Retention**. A telemarketer's team is the department on their employee record (anything else counts as Acquisition); the Super Admin changes it by moving the employee, and within one tracking run (five minutes) the numbers they held go back to the old team's pool and their Leads page shows the new team.

| Category | Who | The call is for |
| --- | --- | --- |
| `ACQUISITION` | not registered on ChezaScore | registration |
| `CONVERSION` | registered, never deposited | first deposit |
| `RETENTION` | last deposit older than the quiet days | a new deposit |
| `ACTIVE` | deposited within the quiet days | nobody calls |

- `leads.category` is set by `LeadTeamsService.sync()` at the end of every tracking run, from `registered_at` and `last_deposit_at`. A number that changes category is unassigned and joins the new team's pool. New uploads start in Acquisition until their first look-up (up to 300 look-ups per run).
- `last_deposit_at` comes from `player_deposits` (SHA-256 of the phone, latest successful deposit), filled from every transaction page the tracking reads. The whole transaction history is read once, 100 pages per run, then only new pages.
- Quiet days: `organizations.settings.leadTeams.quietDays`, default 14, 1–365, Super Admin only (`PUT /leads/teams/settings`); saving sorts again at once.
- `POST /leads/category` (`lead:assign`) places numbers in a category by hand (`category_pinned`), or with `AUTO` hands them back to the system.
- `GET /leads/teams` (`lead:read:all`): people, numbers and pool per team. `GET /leads?category=` filters; `GET /leads/summary` returns `categories` and the caller's `team`; `GET /leads/team` returns each person's `team`.
- Assigning and hand-outs only give a person numbers of their own team.
- `PLATFORM_ALL_PLAYERS` (`.env`, default `false`): reserved for sorting every ChezaScore player, not only uploaded numbers. Setting it to `true` does nothing yet beyond being reported by `GET /leads/teams`.

## What counts for whom

Performance and "My results" are built from `lead_credits`, not from the numbers' current state.

- **One player, one number.** A player who came through a sign-up link but was never uploaded gets a number of their own (`ReferralsService.creditLeads`), so link players and called numbers are the same kind of record.
- **One deposit, one credit.** A credit's `key` is the platform transaction id for a deposit and the number's id for a registration, unique per company (`organization_id, kind, key`). A deposit read twice, or seen through both the link and the number, counts once.
- **Owner.** `leads.owner_id / owner_team / owner_since` say whose the player is. Acquisition: the person the registration is credited to, from the registration. Conversion and Retention: the person holding the number, from their call (`claimOwners`). A deposit counts for the owner when it happened on or after `owner_since` (`creditDeposits`, plus a catch-up from `lead_deposits` in `writeCredits`).
- **Acquisition keeps the count until the number moves.** A registered player with no deposit stays in Acquisition for `settings.leadTeams.firstDepositDays` (default 7, 1–90, Super Admin) and then moves to Conversion. Moving to Conversion or Retention, by the system or by hand, clears the owner and sets `left_acquisition`; an Active player keeps their owner until they go quiet.
- **Links are for Acquisition only.** `GET /referrals/me` returns `allowed`; `POST /referrals/me` answers 403 `REFERRAL_ACQUISITION_ONLY` for the other teams, and their links stop bringing credit.
- **A team change starts the person again.** `telemarketer_teams` holds each person's team and `since`. On a change their owned players are released, and their own figures only count credits and calls in the new team from `since` on. Company totals keep everything.
- `GET /leads/performance/me` (`lead:read`): the caller's own figures for `from`–`to`; the screens ask for today, this week (from Monday), this month and this year in East Africa Time. `deposited` is the number of players whose first counted deposit fell in the period; `depositAmount` sums every counted deposit.

## Players list

`GET /leads/players?from&to&userId&page&limit` (`lead:read`) lists the players
counted for a person in the period: those who signed up through their link and
those who registered after their call, one row each (`source` is `LINK`,
`CALL` or `BOTH`). A telemarketer always gets their own; someone with
`lead:read:all` names a person or gets everyone's. It reads the same
`lead_credits` as the results cards, so its totals equal them. A player who
has moved on to another team stays on the list with `movedAt`
(`leads.left_acquisition_at`); deposits after the move were never credited, so
the money stops at the move. The Leads page shows it as the Players tab.

## Who adds sign-up links

Links are handed out by the Lead Telemarketer and admins (`referral:manage`;
the Super Admin has it like everything else). `GET /referrals/links` lists the
Acquisition telemarketers with their links, `POST /referrals/users/:userId/links`
gives a person a link and `DELETE /referrals/links/:id` takes one away. A
telemarketer only reads their link (`GET /referrals/me` returns `canEdit:
false`); `POST`/`DELETE /referrals/me` are refused for them with
`REFERRAL_MANAGED_FOR_YOU`. The screen is the Sign-up links card on the Assign
numbers page, Acquisition tab.
