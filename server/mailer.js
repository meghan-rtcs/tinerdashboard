// Gmail mailer via the Replit Gmail connection. Sends only to the connected
// account's OWN address (fetched from the Gmail profile) — never to
// user-supplied recipients — so the "forgot password" email can only ever
// land in the owner's inbox.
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

// Returns the email address of the connected Gmail account.
async function ownEmailAddress() {
  const profile = await gmailFetch('/gmail/v1/users/me/profile');
  if (!profile.emailAddress) throw new Error('Gmail profile has no email address');
  return profile.emailAddress;
}

// Sends a plain-text email from the connected account to itself.
async function sendSelfEmail(subject, body) {
  const addr = await ownEmailAddress();
  const raw = [
    `From: ${addr}`,
    `To: ${addr}`,
    `Subject: ${subject}`,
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
  return addr;
}

module.exports = { sendSelfEmail };
