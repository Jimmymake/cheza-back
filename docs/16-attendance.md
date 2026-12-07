# 16 — Attendance

The daily staff register. A supervisor marks each person each morning; nobody clocks in for themselves. Code: `src/modules/attendance/`.

## Who does what

| Permission | Meaning |
|---|---|
| `attendance:read` | See the register and monthly summary for your own department |
| `attendance:read:all` | See every department |
| `attendance:manage` | Mark the register, for the people you can see |

"Your own department" is the department on the caller's own employee record. Starting permissions: the Lead Telemarketer has `attendance:read` and `attendance:manage` (marks the Telemarketers), Finance has `attendance:read` and `attendance:read:all` (reads everyone, marks nobody), and the Super Admin has all three.

## Rules

- A mark is `PRESENT`, `LATE`, `ABSENT` or `ON_LEAVE`, with an optional note. One mark per person per day; marking again replaces it.
- Days are East Africa Time. A day that has not come yet cannot be opened or marked; past days can be corrected.
- The register lists employees whose status is Active, Probation or On leave and who are not deleted.
- Marking someone outside your scope is refused whole (`403 ATTENDANCE_OUT_OF_SCOPE`); nothing is saved.
- Each save writes one `attendance.marked` audit entry with the day and the counts.

## Endpoints

| Endpoint | Permission | Returns |
|---|---|---|
| `GET /attendance?date=2026-12-07` | `attendance:read` | The day's register: `people` (each with `status`, `note`, `markedAt`, or nulls when not marked), `counts`, `total`, `marked`, `notMarked`, `canMark`. Today when `date` is left out |
| `PUT /attendance` | `attendance:manage` | Body `{ date, entries: [{ employeeId, status, note? }] }`. Saves and returns the register |
| `GET /attendance/summary?from=&to=` | `attendance:read` | Per person: days `PRESENT`, `LATE`, `ABSENT`, `ON_LEAVE` and `daysMarked`; plus `totals`. One year at most |
