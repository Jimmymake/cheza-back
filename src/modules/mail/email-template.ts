/**
 * The ChezaScore look for every email: a navy header with the logo, the
 * message on a white card, and a footer. Built with tables and inline styles
 * only, because email programs ignore most modern CSS.
 */

const NAVY = '#0b1e44';
const ORANGE = '#f26a00';
const ORANGE_SOFT = '#fff1e5';
const TEXT = '#334155';
const MUTED = '#64748b';
const FONT =
  "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";

export interface EmailContent {
  /** Shown at the top of the card. */
  heading: string;
  /** The message as plain text; a blank line starts a new paragraph. */
  body: string;
  /** A link in the body that should be shown as a button. */
  action?: { label: string; url: string };
  /** A one-time code in the body that should be shown large. */
  code?: string;
  /** Web address of the logo. Without it the name is written out. */
  logoUrl?: string;
  year?: number;
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function paragraph(text: string): string {
  const lines = text.split('\n').map(escapeHtml).join('<br>');
  return `<p style="margin:0 0 16px;font-family:${FONT};font-size:15px;line-height:1.6;color:${TEXT};">${lines}</p>`;
}

function button(action: { label: string; url: string }): string {
  const url = escapeHtml(action.url);
  return [
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 20px;"><tr>`,
    `<td align="center" bgcolor="${ORANGE}" style="border-radius:8px;">`,
    `<a href="${url}" target="_blank" style="display:inline-block;padding:14px 28px;font-family:${FONT};font-size:15px;font-weight:700;color:#ffffff;text-decoration:none;border-radius:8px;">${escapeHtml(action.label)}</a>`,
    `</td></tr></table>`,
    `<p style="margin:0 0 16px;font-family:${FONT};font-size:12px;line-height:1.6;color:${MUTED};">If the button does not work, copy this link into your browser:<br><a href="${url}" style="color:${NAVY};word-break:break-all;">${url}</a></p>`,
  ].join('');
}

function codeBox(code: string): string {
  return [
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="margin:8px 0 20px;"><tr>`,
    `<td align="center" bgcolor="${ORANGE_SOFT}" style="padding:18px 12px;border:1px solid #f9c79f;border-radius:10px;">`,
    `<span style="font-family:'Courier New',Courier,monospace;font-size:32px;font-weight:700;letter-spacing:8px;color:${NAVY};">${escapeHtml(code)}</span>`,
    `</td></tr></table>`,
  ].join('');
}

/** The whole email as HTML. Everything from the caller is escaped. */
export function renderEmail(content: EmailContent): string {
  const year = content.year ?? new Date().getFullYear();
  const blocks = content.body
    .split(/\n\s*\n/)
    .map((block) => block.trim())
    .filter(Boolean)
    .map((block) => {
      if (content.action && block === content.action.url) {
        return button(content.action);
      }
      if (content.code && block === content.code) return codeBox(content.code);
      return paragraph(block);
    })
    .join('');

  const logo = content.logoUrl
    ? `<img src="${escapeHtml(content.logoUrl)}" width="184" height="28" alt="ChezaScore" style="display:block;border:0;outline:none;font-family:${FONT};font-size:22px;font-weight:800;color:#ffffff;">`
    : `<span style="font-family:${FONT};font-size:24px;font-weight:800;font-style:italic;color:${ORANGE};">Cheza</span><span style="font-family:${FONT};font-size:24px;font-weight:800;font-style:italic;color:#ffffff;">Score</span>`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(content.heading)}</title>
</head>
<body style="margin:0;padding:0;background-color:#eef1f6;">
<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" bgcolor="#eef1f6">
<tr><td align="center" style="padding:32px 12px;">
<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="max-width:560px;">
<tr><td align="center" bgcolor="${NAVY}" style="padding:26px 24px;border-radius:12px 12px 0 0;">${logo}</td></tr>
<tr><td bgcolor="${ORANGE}" height="4" style="height:4px;font-size:0;line-height:0;">&nbsp;</td></tr>
<tr><td bgcolor="#ffffff" style="padding:32px 32px 16px;">
<h1 style="margin:0 0 20px;font-family:${FONT};font-size:21px;line-height:1.35;font-weight:700;color:${NAVY};">${escapeHtml(content.heading)}</h1>
${blocks}
</td></tr>
<tr><td bgcolor="#f8fafc" style="padding:20px 32px 24px;border-top:1px solid #e2e8f0;border-radius:0 0 12px 12px;">
<p style="margin:0 0 6px;font-family:${FONT};font-size:13px;line-height:1.5;font-weight:700;color:${NAVY};">ChezaScore</p>
<p style="margin:0 0 6px;font-family:${FONT};font-size:12px;line-height:1.6;color:${MUTED};">This message was sent automatically by the ChezaScore staff system. Please do not reply to it.</p>
<p style="margin:0;font-family:${FONT};font-size:12px;line-height:1.6;color:${MUTED};">Never share codes or links from this email with anyone. &copy; ${year} ChezaScore. All rights reserved.</p>
</td></tr>
</table>
</td></tr>
</table>
</body>
</html>`;
}
