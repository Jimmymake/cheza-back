# Attendance

Everyone checks themselves in when they start and out when they finish. Nobody marks the register for them. A supervisor can only correct a day afterwards, and the correction is recorded.

## Flow

1. The strip at the top of every page shows the person's next step: **Check in**, **Check out**, or the hours they worked.
2. Pressing the button emails a six-digit code (valid 10 minutes, 5 tries, once). Entering it records the time. This code is asked of everybody and has nothing to do with the two-step sign-in permission.
3. Without the permission `attendance:anywhere` the request must come from one of the office addresses. The Super Admin always may.
4. Finance (`attendance:read:all`) and supervisors (`attendance:read`, own department and its teams) see the register: check-in, check-out, hours, status and work done, grouped by department.

If the server has no email set up (`EMAIL_API_KEY` empty) no code can be sent, so the check-in goes through without one. In production email is configured.

## Rules

- **Shifts.** Each employee is on `DAY` or `NIGHT` (`employees.shift`, set in the register by someone with `attendance:manage`). Start and end times and the minutes of grace are in `organizations.settings.attendance` (defaults 08:00–17:00, 20:00–05:00, 15 minutes), changed by the Super Admin.
- **Status.** A check-in after the shift's start plus the grace is `LATE`, otherwise `PRESENT`. A past day with no check-in shows as `ABSENT` and an employee whose employment status is on leave shows as `ON_LEAVE`; neither is stored unless a supervisor sets it.
- **Working day.** A night shift belongs to the day it started on: a check-in before noon by someone on nights counts for the previous day.
- **Check-out.** Closes the check-in of the last 24 hours. With no check-out the day shows "No check-out" and has no hours until a supervisor corrects it; hours are never guessed.
- **Office addresses.** `settings.attendance.officeIps`: single addresses (`41.90.1.2`) or IPv4 ranges (`10.0.0.0/24`). While the list is empty the rule is not applied. Behind a reverse proxy set `TRUST_PROXY` (1 for a single nginx) or every request appears to come from the proxy.
- **A changed office address.** Each time someone without the permission opens the system from an address that is not an office address, the person and the address are noted for an hour (Redis `attendance:refused:*`). When 3 different people share one such address, every Super Admin of the company is emailed once (at most once per address in 6 hours) with a link to **Attendance → Shifts and office**, where the address shows with **Allow** and **Dismiss**. Allow adds it to the office addresses (`POST /attendance/settings/office-address`, Super Admin, audit `attendance.office_address_allowed`); nothing changes by itself.
- **Work done.** What the system recorded between check-in and check-out (16 hours after check-in when there is no check-out): calls and numbers reached from `lead_calls`, registrations and deposits from `lead_credits`. Only telemarketing work is in the system; other departments show hours only.

## Endpoints

| Method | Path | Permission | |
| --- | --- | --- | --- |
| GET | `/attendance/me` | signed in | The caller's day and next step |
| POST | `/attendance/me/code` | signed in | `{action: IN\|OUT}` emails the code |
| POST | `/attendance/me/check` | signed in | `{action, code}` records the time |
| GET | `/attendance?date=` | `attendance:read` | The register for a day |
| GET | `/attendance/summary?from=&to=` | `attendance:read` | Days per status, hours, days without a check-out |
| PUT | `/attendance/correct` | `attendance:manage` | `{employeeId, date, checkIn?, checkOut?, status?, note?}`; clock times in East Africa Time |
| PUT | `/attendance/shift` | `attendance:manage` | `{employeeId, shift}` |
| GET | `/attendance/settings` | `attendance:read` | Shift times, grace, office addresses, the caller's address |
| PUT | `/attendance/settings` | Super Admin | The same, to save |

Errors: `ATTENDANCE_NO_EMPLOYEE`, `ATTENDANCE_NOT_AT_OFFICE`, `ATTENDANCE_ALREADY_CHECKED_IN`, `ATTENDANCE_NOT_CHECKED_IN`, `ATTENDANCE_CODE_INVALID`, `ATTENDANCE_CODE_EXPIRED`, `ATTENDANCE_CODE_TOO_SOON`, `ATTENDANCE_CODE_SEND_FAILED`, `ATTENDANCE_TIMES_INVALID`, `ATTENDANCE_OUT_OF_SCOPE`.

Audit: `attendance.checked_in`, `attendance.checked_out`, `attendance.corrected` (before and after), `attendance.shift_changed`, `attendance.settings_updated`.

## View only until checked in

A telemarketer (the `TELEMARKETER` role, without `TELEMARKETER_LEAD` or
`SUPER_ADMIN`) can look at everything they normally see, but every change is
refused with `ATTENDANCE_CHECK_IN_REQUIRED` until they have checked in, and
again after they check out. Signing in and out and the check-in itself are
always allowed. `GET /attendance/me` returns `viewOnly` so the screens can
disable their buttons. Someone with no employee record cannot check in, so
they are not held back: give every telemarketer an employee record.
