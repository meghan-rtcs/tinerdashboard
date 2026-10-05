// Gmail mailer using SMTP with an app password. Sends FROM the Gmail account
// in GMAIL_USER. Recipients are restricted to known dashboard users by the
// callers (never raw user input), so emails can only go to registered accounts.
const nodemailer = require('nodemailer');

let transporter = null;

function getTransporter() {
  const user = process.env.GMAIL_USER;
  const pass = process.env.GMAIL_APP_PASSWORD;
  if (!user || !pass) {
    throw new Error('GMAIL_USER and GMAIL_APP_PASSWORD must be set to send email');
  }
  if (!transporter) {
    transporter = nodemailer.createTransport({
      host: 'smtp.gmail.com',
      port: 465,
      secure: true,
      // Google shows app passwords in groups of four with spaces; strip them.
      auth: { user, pass: pass.replace(/\s+/g, '') },
    });
  }
  return transporter;
}

// Sends a plain-text email from the Gmail account. Returns the sender address.
async function sendEmail(to, subject, body) {
  const from = process.env.GMAIL_USER;
  await getTransporter().sendMail({ from, to, subject, text: body });
  return from;
}

module.exports = { sendEmail };
