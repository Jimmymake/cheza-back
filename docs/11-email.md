# Email

The email service sends employee invitations, password-reset links, the code that confirms deleting an employee, and two-step sign-in codes.

## How emails look

Every email uses one ChezaScore design (`src/modules/mail/email-template.ts`): a navy header with the logo, an orange line, the message on a white card, and a footer. Callers still write the message as plain words and may add:

- `heading`: the title on the card (the subject when left out);
- `action: { label, url }`: the line of the body that is exactly `url` becomes an orange button, with the link repeated underneath to copy;
- `code`: the line of the body that is exactly the code is shown large.

Everything a caller passes is escaped. The logo is `cheza-fro/public/logo-email.png` (a PNG, because email programs do not show AVIF), loaded from `EMAIL_LOGO_URL`. Set `EMAIL_FORMAT=text` to go back to plain words, for example if the provider does not show HTML.

## Employee invitations

When an employee is created with an email, the system:

1. Creates a login for that email with status `INVITED`. It has no usable
   password and cannot sign in.
2. Adds the user to the organization and gives them the role that fits where
   they work (Finance → `FINANCE`, Support → `SUPPORT`, Tech → `TECH`,
   Telemarketers → `TELEMARKETER`, the Lead Telemarketer designation →
   `TELEMARKETER_LEAD`). No match means no role.
3. Emails a one-time link: `FRONTEND_URL/accept-invite?token=...`.
4. On that page the person chooses a password (12+ characters). The account
   becomes `ACTIVE` and they are sent to the login page.

Rules:

- Only a hash of the token is stored (`user_invitations.token_hash`). The token
  and the link are never logged or written to the audit log.
- A link works once and expires after `INVITE_TTL_HOURS` (default 72).
- If the email cannot be sent the employee is still saved; the create response
  has `invitation: "failed"` and `POST /employees/:id/invitation` sends a new
  link (which cancels the old one).
- An email that already has a working login is linked to the employee and not
  invited again (`invitation: "existing_user"`).

| Variable | Default | Purpose |
|---|---|---|
| `FRONTEND_URL` | first `CORS_ORIGINS` entry | Base URL of links in emails |
| `INVITE_TTL_HOURS` | `72` | How long an invitation link is valid |

## Provider

Sending uses the NumberFever HTTP API, not an SMTP server:

```text
POST https://email.numberfever.com/send-email
Content-Type: application/json

{
  "apiKey": "...",
  "email": "recipient@example.com",
  "title": "Subject",
  "body": "Message body"
}
```

The API key is read from `EMAIL_API_KEY` in `.env`. Never commit it; `.env` is
gitignored. `.env.example` contains an empty placeholder only.

| Variable | Default | Purpose |
|---|---|---|
| `EMAIL_API_URL` | `https://email.numberfever.com/send-email` | Send endpoint |
| `EMAIL_API_KEY` | none | Provider API key; mail sending fails if unset |
| `EMAIL_API_TIMEOUT_MS` | `10000` | Abort timeout for a send request |
| `EMAIL_FORMAT` | `html` | `html` sends the designed email; `text` sends the plain words |
| `EMAIL_LOGO_URL` | `FRONTEND_URL/logo-email.png` | Logo in the email header. Must be a public `https` address; otherwise the name is written out |

## Usage

```ts
import { MailService } from '@/modules/mail/mail.service';

constructor(private readonly mail: MailService) {}

await this.mail.send({
  to: 'user@example.com',
  subject: 'Welcome',
  body: 'Your account is ready.',
});
```

`MailService` is exported by `MailModule`, which is imported by `AppModule`.
`isConfigured()` reports whether an API key is present. Transport failures and
non-2xx provider responses raise `InternalServerErrorException`; provider
response bodies and API keys are never logged.

Test with:

```bash
npm test -- mail.service
```
