import { config } from './config.js';

export interface Attachment { filename: string; content: Buffer }
export interface Mail { to: string; subject: string; text: string; attachments: Attachment[] }

export function mailConfigured(): boolean {
  return config.mailProvider === 'log' || (!!config.mailApiKey && !!config.mailFrom);
}

// Sends an e-mail from the server (Resend or SendGrid). Throws on failure.
export async function sendMail(m: Mail): Promise<void> {
  if (config.mailProvider === 'log') {
    console.log(`[mail:log] to=${m.to} subject="${m.subject}" attachments=${m.attachments.map((a) => `${a.filename}(${a.content.length}b)`).join(',')}`);
    return;
  }
  if (!config.mailApiKey || !config.mailFrom) throw new Error('mail not configured (MAIL_API_KEY, MAIL_FROM)');

  if (config.mailProvider === 'sendgrid') {
    const r = await fetch('https://api.sendgrid.com/v3/mail/send', {
      method: 'POST',
      headers: { Authorization: `Bearer ${config.mailApiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        personalizations: [{ to: [{ email: m.to }] }],
        from: { email: config.mailFrom },
        subject: m.subject,
        content: [{ type: 'text/plain', value: m.text }],
        attachments: m.attachments.map((a) => ({
          filename: a.filename, type: 'application/pdf', disposition: 'attachment', content: a.content.toString('base64'),
        })),
      }),
    });
    if (!r.ok) throw new Error(`SendGrid ${r.status}: ${(await r.text()).slice(0, 300)}`);
    return;
  }

  const r = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${config.mailApiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from: config.mailFrom,
      to: [m.to],
      subject: m.subject,
      text: m.text,
      attachments: m.attachments.map((a) => ({ filename: a.filename, content: a.content.toString('base64') })),
    }),
  });
  if (!r.ok) throw new Error(`Resend ${r.status}: ${(await r.text()).slice(0, 300)}`);
}
