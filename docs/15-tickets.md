# Tickets

A ticket is a problem a ChezaScore player reported: a deposit that did not show, a withdrawal, an account, bonus or bet issue. Staff record it with the player's phone number and Support works it until it is resolved and closed. Code: `src/modules/tickets/`.

## Who does what

| Permission | Allows |
|---|---|
| `ticket:read` | Open the ticket list. On its own it shows only tickets the person raised or was given. |
| `ticket:read:all` | See every ticket in the organization. |
| `ticket:create` | Raise a ticket. |
| `ticket:update` | Change status (open, in progress, resolved), priority and type. People with this permission are the ones a ticket can be assigned to. |
| `ticket:assign` | Give a ticket to a person, or take it off them. |
| `ticket:close` | Close a ticket, and reopen a resolved or closed one. |
| `ticket_comment:create` | Comment on a ticket the person can see. |

Starting permissions (the seed; a Super Admin can change them on the Users & roles page): **Support** has all of them. **Telemarketers** have `ticket:read`, `ticket:create` and `ticket_comment:create`, so they raise a ticket for a player they are talking to and follow their own. **Lead Telemarketers** have the same plus `ticket:read:all`, so they see everyone's. **Tech** sees every ticket and resolves them (`ticket:read`, `ticket:read:all`, `ticket:update`, `ticket:close`, `ticket_comment:create`) but does not raise or assign. **Finance** only looks: `ticket:read` and `ticket:read:all`.

## Rules

- The number (`TKT-0001`) counts up per organization.
- The phone is stored like leads: digits with the country code (`254712345678`). An unreadable number is refused (`400 INVALID_PHONE`).
- Status: `OPEN` -> `IN_PROGRESS` -> `RESOLVED` -> `CLOSED`. Assigning an open ticket moves it to in progress.
- Marking a ticket resolved needs a note of how it was solved (`400 RESOLUTION_REQUIRED`).
- A closed ticket cannot be changed or assigned until it is reopened (`400 TICKET_CLOSED`). Reopening returns it to open.
- A ticket can only be assigned to someone who can work tickets (`400 NOT_AN_AGENT`).
- The list shows urgent tickets first, then the ones waiting longest.
- Every change is written to the audit log (`ticket.created`, `.updated`, `.resolved`, `.assigned`, `.unassigned`, `.closed`, `.reopened`, `ticket_comment.created`).

## Endpoints

```http
GET    /api/v1/tickets?status=&priority=&category=&assignedTo=&search=&page=&limit=
GET    /api/v1/tickets/summary
GET    /api/v1/tickets/agents
POST   /api/v1/tickets
GET    /api/v1/tickets/:id
PATCH  /api/v1/tickets/:id
POST   /api/v1/tickets/:id/assign      { "userId": "<uuid>" | null }
POST   /api/v1/tickets/:id/close
POST   /api/v1/tickets/:id/reopen
POST   /api/v1/tickets/:id/comments    { "body": "..." }
```

`assignedTo` is `me`, `unassigned` or a user id. `search` matches the phone, the ticket number (`TKT-0012` or `12`), the subject or the player's name.

Not built yet: attachments, notifying the person who raised a ticket, and support reports.
