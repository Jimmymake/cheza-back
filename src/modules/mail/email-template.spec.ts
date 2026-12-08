import { renderEmail } from './email-template';

describe('ChezaScore email', () => {
  const email = renderEmail({
    heading: 'Welcome to ChezaScore',
    body: [
      'Hello Jane,',
      '',
      'Use the button below to create your password:',
      '',
      'https://app.example.com/accept-invite?token=abc&x=1',
      '',
      'Enter this code:',
      '',
      '482913',
      '',
      'The link works once.\nIgnore this if it was not you.',
    ].join('\n'),
    action: {
      label: 'Create my password',
      url: 'https://app.example.com/accept-invite?token=abc&x=1',
    },
    code: '482913',
    logoUrl: 'https://app.example.com/logo-email.png',
    year: 2026,
  });

  it('has the logo, the heading and the footer', () => {
    expect(email).toContain('src="https://app.example.com/logo-email.png"');
    expect(email).toContain('alt="ChezaScore"');
    expect(email).toContain('>Welcome to ChezaScore</h1>');
    expect(email).toContain('&copy; 2026 ChezaScore');
  });

  it('turns the link into a button and still shows it to copy', () => {
    const href =
      'href="https://app.example.com/accept-invite?token=abc&amp;x=1"';
    expect(email.split(href).length - 1).toBe(2);
    expect(email).toContain('>Create my password</a>');
  });

  it('shows the code large, once', () => {
    expect(email.split('482913').length - 1).toBe(1);
    expect(email).toContain('letter-spacing:8px');
  });

  it('keeps line breaks inside a paragraph', () => {
    expect(email).toContain('The link works once.<br>Ignore this');
  });

  it('writes the name out when there is no logo address', () => {
    const plain = renderEmail({ heading: 'Hi', body: 'Hello' });
    expect(plain).not.toContain('<img');
    expect(plain).toContain('>Cheza</span>');
  });

  it('escapes anything a person typed, such as a name', () => {
    const risky = renderEmail({
      heading: 'Hi <b>there</b>',
      body: 'Hello <script>alert(1)</script>,',
    });
    expect(risky).not.toContain('<script>');
    expect(risky).toContain('&lt;script&gt;');
    expect(risky).toContain('Hi &lt;b&gt;there&lt;/b&gt;');
  });
});
