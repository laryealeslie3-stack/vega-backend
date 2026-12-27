// Push notifications: the queue in the database and the sender. Expo is a stand-in; nothing is sent.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import EmbeddedPostgres from 'embedded-postgres';
import { applySql } from '../scripts/apply-sql';

const port = 7950 + Math.floor(Math.random() * 40);
const dataDir = mkdtempSync(path.join(tmpdir(), 'vega-push-'));
const pg = new EmbeddedPostgres({ databaseDir: dataDir, user: 'postgres', password: 'postgres', port, persistent: false });
type Sent = { to: string; title: string; badge: number; channelId: string; data: Record<string, unknown> };

describe('push notifications', () => {
  let db: typeof import('../src/db/pg');
  let push: typeof import('../src/modules/notifications/push');
  const realFetch = globalThis.fetch;
  let sent: Sent[] = [];
  let send: (messages: Sent[]) => Response;
  let receipts: Record<string, unknown> = {};
  const accept = (messages: Sent[]) => Response.json({ data: messages.map((m) => ({ status: 'ok', id: `t-${m.to}-${m.data.notificationId}` })) });

  const newUser = async (name: string) =>
    (await db.one<{ id: string }>('fn_user_create', [`${name}@example.com`, 'hash', name, null, 'user', null, null, true, false]))!.id;
  const register = (user: string, token: string) => db.scalar('fn_device_token_upsert', [user, token, 'android']);
  const notify = (user: string, type: string) => db.scalar('fn_notify', [user, type, `Title ${type}`, 'Body', JSON.stringify({ bookingId: 'b1' })]);
  const later = () => db.pool.query("UPDATE notifications SET push_after = now() - interval '1 second'");
  const tokens = async () => (await db.pool.query('SELECT token FROM device_tokens ORDER BY token')).rows.map((r) => r.token);

  before(async () => {
    await pg.initialise();
    await pg.start();
    await pg.createDatabase('vega');
    const url = `postgresql://postgres:postgres@localhost:${port}/vega`;
    await applySql(url);
    Object.assign(process.env, { NODE_ENV: 'test', DATABASE_URL: url, JWT_ACCESS_SECRET: 'test-secret-test-secret-test-secret-12' });
    db = await import('../src/db/pg');
    push = await import('../src/modules/notifications/push');
    globalThis.fetch = (async (url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      if (url.endsWith('/getReceipts')) return Response.json({ data: receipts });
      assert.equal(url, 'https://exp.host/--/api/v2/push/send');
      const answer = send(body);
      if (answer.ok) sent.push(...body);
      return answer;
    }) as typeof fetch;
  });
  after(async () => {
    globalThis.fetch = realFetch;
    await db.pool.end();
    await pg.stop();
    rmSync(dataDir, { recursive: true, force: true, maxRetries: 5 });
  });

  it('sends each important notification once to every phone of the person', async () => {
    send = accept;
    const ann = await newUser('ann');
    await notify(ann, 'booking_confirmed'); // no phone yet: only in the app
    await register(ann, 'ExpoPushToken[a1]');
    await register(ann, 'ExpoPushToken[a2]');
    await notify(ann, 'booking_on_way');
    await notify(ann, 'chat_message');
    await notify(ann, 'booking_placed'); // what she just did herself
    await Promise.all([push.sendWaitingPushes(), push.sendWaitingPushes()]);
    assert.deepEqual(sent.map((m) => `${m.to} ${m.data.type} ${m.channelId}`).sort(), [
      'ExpoPushToken[a1] booking_on_way updates', 'ExpoPushToken[a1] chat_message messages',
      'ExpoPushToken[a2] booking_on_way updates', 'ExpoPushToken[a2] chat_message messages',
    ]);
    assert.equal(sent[0].badge, 4);
    assert.equal(sent[0].data.userId, ann);
    assert.equal(sent[0].data.bookingId, 'b1');
    await later();
    await push.sendWaitingPushes();
    assert.equal(sent.length, 4);
  });

  it('tries again when Expo cannot be reached, five times at most, and never sends old news', async () => {
    sent = [];
    const bob = await newUser('bob');
    await register(bob, 'ExpoPushToken[b1]');
    await notify(bob, 'job_assigned');
    send = () => new Response('busy', { status: 503 });
    await assert.rejects(push.sendWaitingPushes(), /503/);
    send = accept;
    await push.sendWaitingPushes();
    assert.equal(sent.length, 0, 'waits a minute first');
    await later();
    await push.sendWaitingPushes();
    assert.equal(sent.length, 1);

    await notify(bob, 'job_cancelled');
    send = () => new Response('busy', { status: 503 });
    for (let i = 0; i < 5; i += 1) {
      await later();
      await assert.rejects(push.sendWaitingPushes(), /503/);
    }
    send = accept;
    await later();
    await push.sendWaitingPushes();
    assert.equal(sent.length, 1);

    await notify(bob, 'job_assigned');
    await db.pool.query("UPDATE notifications SET created_at = now() - interval '2 hours' WHERE push_state = 'waiting'");
    await push.sendWaitingPushes();
    assert.equal(sent.length, 1);
  });

  it('respects the switch in the profile, a blocked account and a new password', async () => {
    sent = [];
    const cat = await newUser('cat');
    await register(cat, 'ExpoPushToken[c1]');
    await db.scalar('fn_user_update_preferences', [cat, JSON.stringify({ push: false })]);
    await notify(cat, 'job_assigned');
    await db.scalar('fn_user_update_preferences', [cat, JSON.stringify({ push: true })]);
    await push.sendWaitingPushes();
    assert.equal(sent.length, 0);
    await db.pool.query("UPDATE users SET status = 'suspended' WHERE id = $1", [cat]);
    await notify(cat, 'job_assigned');
    await push.sendWaitingPushes();
    assert.equal(sent.length, 0);
    await db.scalar('fn_user_set_password', [cat, 'other-hash', true]);
    assert.ok(!(await tokens()).includes('ExpoPushToken[c1]'));
  });

  it('gives a phone to the person who logged in last, and forgets it after logging out', async () => {
    sent = [];
    const [dan, eve] = [await newUser('dan'), await newUser('eve')];
    await register(dan, 'ExpoPushToken[shared]');
    await register(eve, 'ExpoPushToken[shared]');
    await db.scalar('fn_device_token_remove', [dan, 'ExpoPushToken[shared]']); // not Dan's any more
    await notify(dan, 'chat_message');
    await notify(eve, 'chat_message');
    await push.sendWaitingPushes();
    assert.deepEqual(sent.map((m) => m.data.userId), [eve]);
    await db.scalar('fn_device_token_remove', [eve, 'ExpoPushToken[shared]']);
    assert.ok(!(await tokens()).includes('ExpoPushToken[shared]'));
  });

  it('forgets phones without the app: at once, or from the receipt later', async (t) => {
    const errors = t.mock.method(console, 'error', () => undefined);
    const fay = await newUser('fay');
    for (const x of ['f1', 'f2', 'f3']) await register(fay, `ExpoPushToken[${x}]`);
    send = (messages) => Response.json({
      data: messages.map((m) => m.to.includes('f1') ? { status: 'error', message: 'gone', details: { error: 'DeviceNotRegistered' } } : { status: 'ok', id: m.to }),
    });
    await db.pool.query('DELETE FROM push_receipts');
    await notify(fay, 'booking_arrived');
    await push.sendWaitingPushes();
    assert.deepEqual((await tokens()).filter((x) => x.includes('[f')), ['ExpoPushToken[f2]', 'ExpoPushToken[f3]']);
    receipts = {
      'ExpoPushToken[f2]': { status: 'error', message: 'gone', details: { error: 'DeviceNotRegistered' } },
      'ExpoPushToken[f3]': { status: 'error', message: 'no key', details: { error: 'InvalidCredentials' } },
    };
    await push.checkPushReceipts(); // too early
    assert.equal((await tokens()).filter((x) => x.includes('[f')).length, 2);
    await db.pool.query("UPDATE push_receipts SET check_at = now() - interval '1 second'");
    await push.checkPushReceipts();
    assert.deepEqual((await tokens()).filter((x) => x.includes('[f')), ['ExpoPushToken[f3]']);
    assert.match(String(errors.mock.calls[0].arguments[0]), /InvalidCredentials/);
    assert.equal((await db.pool.query('SELECT 1 FROM push_receipts')).rowCount, 0);
  });
});
