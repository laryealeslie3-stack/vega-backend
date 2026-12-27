import { randomUUID } from 'crypto';
import { env } from '../config/env';

const TRIES = 3;

/**
 * Sends via Resend (https://resend.com/docs/api-reference/emails/send-email) when RESEND_API_KEY is set;
 * otherwise logs to the console (development). Never throws: a mail problem must not undo what the
 * request already saved. Returns whether the email was handed over.
 */
export async function sendEmail(to: string, subject: string, text: string, html?: string): Promise<boolean> {
  if (!env.RESEND_API_KEY) {
    console.log(`[mail:dev] to=${to} subject="${subject}"\n${text}`);
    return true;
  }
  const body = JSON.stringify({ from: env.MAIL_FROM, to, subject, text, html });
  const idempotencyKey = randomUUID(); // the same for each try, so a retry can never send the email twice
  let problem = '';
  for (let attempt = 1; attempt <= TRIES; attempt++) {
    if (attempt > 1) await new Promise((r) => setTimeout(r, 1000 * (attempt - 1)));
    try {
      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${env.RESEND_API_KEY}`,
          'Content-Type': 'application/json',
          'User-Agent': 'vega-backend/1.0', // Resend refuses requests without one
          'Idempotency-Key': idempotencyKey,
        },
        body,
        signal: AbortSignal.timeout(10_000),
      });
      if (res.ok) return true;
      problem = `${res.status} ${await res.text()}`;
      // Too fast, or a fault on their side: try again. A used-up quota, bad key or unverified domain stays wrong.
      if ((res.status !== 429 && res.status < 500) || problem.includes('quota_exceeded')) break;
    } catch (err) {
      problem = String(err);
    }
  }
  console.error('[mail] send failed:', problem);
  return false;
}
