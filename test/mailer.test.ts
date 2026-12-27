// The email sender against a stand-in for Resend: no real email is sent.
import { it } from 'node:test';
import assert from 'node:assert/strict';

it('sends through Resend, tries again only when that can help, and never throws', async (t) => {
  process.env.DATABASE_URL ??= 'postgresql://unused';
  process.env.JWT_ACCESS_SECRET ??= 'test-secret-test-secret-test-secret-12';
  process.env.RESEND_API_KEY = 're_test';
  process.env.MAIL_FROM = 'Vega <no-reply@example.com>';
  const { sendEmail } = await import('../src/utils/mailer');
  t.mock.method(console, 'error', () => undefined);

  let answers: (Response | Error)[] = [];
  const calls: { url: string; init: RequestInit }[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const answer = answers.shift()!;
    if (answer instanceof Error) throw answer;
    return answer;
  });
  const send = async (...next: (Response | Error)[]) => {
    answers = next;
    calls.length = 0;
    return { sent: await sendEmail('a@example.com', 'Hello', 'text', '<p>html</p>'), tries: calls.length };
  };
  const fail = (status: number, name: string) => new Response(JSON.stringify({ name }), { status });

  assert.deepEqual(await send(new Response('{"id":"1"}')), { sent: true, tries: 1 });
  const headers = calls[0].init.headers as Record<string, string>;
  assert.equal(calls[0].url, 'https://api.resend.com/emails');
  assert.equal(headers.Authorization, 'Bearer re_test');
  assert.ok(headers['User-Agent']);
  assert.deepEqual(JSON.parse(calls[0].init.body as string), {
    from: 'Vega <no-reply@example.com>', to: 'a@example.com', subject: 'Hello', text: 'text', html: '<p>html</p>',
  });

  assert.deepEqual(await send(fail(429, 'rate_limit_exceeded'), new Error('offline'), new Response('{}')), { sent: true, tries: 3 });
  assert.equal(new Set(calls.map((c) => (c.init.headers as Record<string, string>)['Idempotency-Key'])).size, 1);
  assert.deepEqual(await send(fail(403, 'validation_error')), { sent: false, tries: 1 });
  assert.deepEqual(await send(fail(429, 'daily_quota_exceeded')), { sent: false, tries: 1 });
});
