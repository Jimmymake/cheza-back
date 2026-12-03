# 12 — Finance

Salary records, monthly payroll runs, and finance reports. Code lives in `src/modules/finance/`.

## Access

| Permission | Allows |
|---|---|
| `salary:read` | See every employee's current salary and salary history |
| `salary:manage` | Add a salary, correct a salary |
| `payroll:read` | See payroll runs and their employee lines |
| `payroll:run` | Create, recalculate, finalize, mark as paid, and cancel runs |
| `finance:report:read` | Yearly summary and department breakdown |
| `finance:report:export` | Download a payroll run as CSV |

The `FINANCE` role has all six by default and nothing else except finance-scoped `audit:read`. See [RBAC](04-rbac-permissions.md#default-permissions-per-role).

Two rules apply to every endpoint:

1. **Own organization only.** Every query filters on the organization in the JWT. A record from another organization returns `404`, never `403`, so its existence is not revealed.
2. **Minimal employee data.** Finance responses include an employee's number, name, job title, status, and department. Email and phone are not included.

## Salary records

- A salary is a monthly amount in one currency: `baseSalary`, `allowances`, `deductions`. `gross = baseSalary + allowances`, `net = gross - deductions`. Deductions cannot exceed gross.
- Salaries form a history. Adding a salary with `effectiveFrom` closes the previous salary the day before. The new date must be later than the latest existing salary's start date.
- `PATCH /salaries/:id` is for corrections to amounts, currency, or notes. Once a salary has been used in a finalized or paid payroll run it is locked (`409 SALARY_LOCKED`); add a new salary instead.
- Salaries are never deleted.
- Every view of salary data writes a `salary.viewed` audit entry.

## Payroll runs

A run pays one organization, for one month, in one currency.

```text
DRAFT ──finalize──> FINALIZED ──mark-paid──> PAID
  │                     │
  └──────cancel─────────┴──> CANCELLED
```

- **Who is included:** employees employed at some point in the month (hired on or before the last day, and not terminated before the first day) who have a salary in the run's currency on the last day of the month. The response `meta.employeesNotIncluded` says how many employed people were left out.
- **How much:** the full monthly amount of the salary in force on the last day of the month. Nothing is prorated for mid-month joiners, leavers, or raises.
- **Drafts are snapshots.** A draft does not follow later salary changes. Call `recalculate` to rebuild it.
- **One live run per month and currency.** Creating a second returns `409 PAYROLL_RUN_EXISTS`. Cancel the first to run the month again. A paid run cannot be cancelled.
- Finalized and paid runs never change.

## Reports

- `GET /finance/reports/summary?year=` — payroll totals per month and currency (finalized and paid runs only), the monthly cost of current salaries, and how many active employees have no salary.
- `GET /finance/reports/payroll-runs/:id/departments` — one run grouped by department.
- `GET /finance/reports/payroll-runs/:id/export` — one run as a CSV download. Each export writes a `finance.report.exported` audit entry.

## Not built yet

- Tax, pension, or statutory deduction calculation. `deductions` is a single amount entered by Finance.
- Proration, overtime, bonuses, and one-off payments.
- Pay frequencies other than monthly.
- Payslips, and bank or mobile-money payment files.
- A second approver: the person who creates a run can also finalize it.
- Kafka events and realtime charts for finance.
