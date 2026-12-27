// Sends one test email, to check RESEND_API_KEY and MAIL_FROM. Usage: npm run mail:test -- you@example.com
import { env } from '../src/config/env';
import { sendEmail } from '../src/utils/mailer';

async function main() {
  const to = process.argv[2];
  if (!to) throw new Error('Usage: npm run mail:test -- you@example.com');
  if (!env.RESEND_API_KEY) throw new Error('RESEND_API_KEY is not set in .env');
  console.log(`Sending from ${env.MAIL_FROM} to ${to} ...`);
  if (!(await sendEmail(to, 'Vega test email', 'Email from the Vega backend works.'))) process.exitCode = 1;
  else console.log('Sent. Check the inbox and the spam folder.');
}
main().catch((err) => {
  console.error(err.message);
  process.exitCode = 1;
});
