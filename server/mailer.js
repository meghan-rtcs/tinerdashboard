// Gmail mailer via the Replit Gmail connection. Sends FROM the connected
// account. Recipients are restricted to known dashboard users by the callers
// (never raw user input), so emails can only go to registered accounts.
const { ReplitConnectors } = require('@replit/connectors-sdk');

function b64url(str) {
  return Buffer.from(str).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function gmailFetch(path, opts) {
  const connectors = new ReplitConnectors();
  const res = await connectors.proxy('google-mail', path, opts || { method: 'GET' });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Gmail API ${res.status}: ${text.slice(0, 200)}`);
  }
  return res.json();
}

// Sends a plain-text email from the connected account.
async function sendEmail(to, subject, body) {
  const profile = await gmailFetch('/gmail/v1/users/me/profile');
  const from = profile.emailAddress;
  if (!from) throw new Error('Gmail profile has no email address');
  const raw = [
    `From: ${from}`,
    `To: ${to}`,
    // RFC 2047-encode non-ASCII subjects so they render correctly everywhere
    `Subject: ${/^[\x20-\x7e]*$/.test(subject) ? subject : '=?UTF-8?B?' + Buffer.from(subject, 'utf8').toString('base64') + '?='}`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset="UTF-8"',
    '',
    body,
  ].join('\r\n');
  await gmailFetch('/gmail/v1/users/me/messages/send', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ raw: b64url(raw) }),
  });
  return from;
}

module.exports = { sendEmail };
