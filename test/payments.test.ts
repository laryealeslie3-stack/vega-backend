// Earnings, notifications, booking chat, favourites + customer stats, uploads, vendor documents,
// service-boy profile extras, guest quotes, vendor sign-up with a proposed area.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import EmbeddedPostgres from 'embedded-postgres';
import type { FastifyInstance } from 'fastify';
import Stripe from 'stripe';
import { fakeStripe } from './fake-stripe';
import { applySql } from '../scripts/apply-sql';

const port = 7600 + Math.floor(Math.random() * 300);
const dataDir = mkdtempSync(path.join(tmpdir(), 'vega-pg6-'));
const pg = new EmbeddedPostgres({ databaseDir: dataDir, user: 'postgres', password: 'postgres', port, persistent: false });

let app: FastifyInstance;
let pool: typeof import('../src/db/pg').pool;

type M = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
const call = (method: M, url: string, payload?: unknown, token?: string) =>
  app.inject({ method, url: `/api/v1${url}`, payload: payload as object, headers: token ? { authorization: `Bearer ${token}` } : undefined });

const stamp = Date.now();
const password = 'Password123!';
const day = new Date(Date.now() + 36 * 3600 * 1000).toISOString().slice(0, 10);
const at = (hhmm: string) => `${day}T${hhmm}:00.000Z`;

let adminToken = '', vendorToken = '', custA = '', custB = '', boyToken = '', boyId = '';
let areaId = '', homeCat = '', vendorId = '';

const selections = { cleaningType: 'standard', bedrooms: '1', bathrooms: '1', footage: 'standard', extras: [] as string[] };

const fake = fakeStripe();
let enableCards: () => void;
let settleAll: () => Promise<void>;

describe('payments: card (Stripe), cash, refunds and what vendors are owed', () => {
  before(async () => {
    await pg.initialise();
    await pg.start();
    await pg.createDatabase('vega');
    const url = `postgresql://postgres:postgres@localhost:${port}/vega`;
    await applySql(url);
    process.env.NODE_ENV = 'test';
    process.env.DATABASE_URL = url;
    process.env.STRIPE_WEBHOOK_SECRET = 'whsec_test';
    process.env.JWT_ACCESS_SECRET = 'test-secret-test-secret-test-secret-12';
    const { buildApp } = await import('../src/app');
    const db = await import('../src/db/pg');
    const { hashPassword } = await import('../src/utils/crypto');
    pool = db.pool;
    const { useStripe } = await import('../src/utils/stripe');
    enableCards = () => useStripe(fake.client);
    settleAll = (await import('../src/modules/payments/service')).settlePayments;
    app = await buildApp();
    await db.one('fn_user_create', [`admin${stamp}@example.com`, await hashPassword(password), 'Admin', null, 'admin', null, null, true, false]);
    adminToken = (await call('POST', '/auth/login', { email: `admin${stamp}@example.com`, password })).json().token;

    homeCat = (await call('GET', '/categories')).json().find((c: any) => c.name === 'Home Cleaning').id;
    areaId = (await call('POST', '/admin/areas', { name: 'Manhattan', city: 'New York', state: 'NY' }, adminToken)).json().id;
    const v = await call('POST', '/admin/vendors', {
      ownerName: 'Vee', email: `v${stamp}@example.com`, phone: '5551234567', businessName: 'Sparkle', categoryIds: [homeCat], areaIds: [areaId], temporaryPassword: 'Temp1234ab',
    }, adminToken);
    vendorId = v.json().vendor.id;
    vendorToken = (await call('POST', '/auth/login', { email: `v${stamp}@example.com`, password: 'Temp1234ab' })).json().token;
    const boy = await call('POST', '/vendor/service-boys', { name: 'Sam Boy', email: `boy-${stamp}@example.com`, phone: '5559990001' }, vendorToken);
    boyId = boy.json().id;
    boyToken = (await call('POST', '/auth/login', { email: `boy-${stamp}@example.com`, password: boy.json().temporaryPassword })).json().token;
    await call('PATCH', '/service-boy/status', { isOnline: true }, boyToken);
    custA = (await call('POST', '/auth/register', { email: `a${stamp}@example.com`, password, name: 'Cathy Customer' })).json().token;
    custB = (await call('POST', '/auth/register', { email: `b${stamp}@example.com`, password, name: 'Bob B' })).json().token;
  });
  after(async () => {
    await app?.close();
    await pool?.end();
    await Promise.race([pg.stop().catch(() => undefined), new Promise((resolve) => setTimeout(resolve, 20000))]);
    try {
      rmSync(dataDir, { recursive: true, force: true, maxRetries: 3 });
    } catch {
      /* cleaned by the OS later */
    }
    setTimeout(() => process.exit(process.exitCode ?? 0), 1500).unref();
  });

  const TOTAL = 210.6; // 190 + 5 fee + 8% tax
  const order = (time: string, paymentMethod?: string) => ({ category: 'home', selections, vendorId, scheduledAt: at(time), address: { line: '1 Main St', city: 'New York' }, ...(paymentMethod ? { paymentMethod } : {}) });
  const ok = async (...a: Parameters<typeof call>) => {
    const r = await call(...a);
    assert.ok(r.statusCode < 300, `${a[0]} ${a[1]} -> ${r.statusCode} ${r.body}`);
    return r.json();
  };
  const book = (time: string, method?: string) => ok('POST', '/bookings', order(time, method), custA);
  const pay = async (id: string) => fake.pay((await ok('POST', `/bookings/${id}/pay`, {}, custA)).clientSecret);
  const check = (id: string) => ok('POST', `/bookings/${id}/payment/check`, {}, custA);
  const mine = (id: string) => ok('GET', `/bookings/${id}`, undefined, custA);
  const vendorHas = async (id: string) => (await ok('GET', '/vendor/bookings', undefined, vendorToken)).some((b: any) => b.id === id);
  const freeAt = async (time: string) => (await ok('GET', `/vendors/${vendorId}/availability?date=${at(time).slice(0, 10)}`)).find((s: any) => s.slot === time).available;
  const types = async (token: string) => (await ok('GET', '/notifications', undefined, token)).map((n: any) => n.type);
  const finish = async (id: string) => {
    await ok('PATCH', `/vendor/bookings/${id}/accept`, {}, vendorToken);
    await ok('PATCH', `/vendor/bookings/${id}/assign`, { serviceBoyId: boyId }, vendorToken);
    await ok('PATCH', `/service-boy/jobs/${id}/accept`, {}, boyToken);
    for (const status of ['on_way', 'arrived', 'in_progress']) await ok('PATCH', `/service-boy/jobs/${id}/status`, { status }, boyToken);
    return ok('PATCH', `/service-boy/jobs/${id}/complete`, {}, boyToken);
  };
  let paidId = '';

  it('without Stripe keys: no card payments, nothing is booked', async () => {
    assert.deepEqual(await ok('GET', '/payments/config'), { cardEnabled: false, publishableKey: null });
    assert.equal((await call('POST', '/bookings', order('10:00', 'card'), custA)).statusCode, 503);
    assert.equal((await ok('GET', '/bookings', undefined, custA)).length, 0);
    enableCards();
    assert.deepEqual(await ok('GET', '/payments/config'), { cardEnabled: true, publishableKey: 'pk_test_fake' });
  });

  it('card: the vendor gets the booking once it is paid, for the exact amount, and only once', async () => {
    const b = await book('10:00', 'card');
    paidId = b.id;
    assert.deepEqual([b.status, b.paymentStatus, b.paymentMethod, b.totalAmount], ['payment_pending', 'pending', 'card', TOTAL]);
    assert.equal(await freeAt('10:00'), false); // the time is held
    assert.equal(await vendorHas(b.id), false);
    assert.equal((await call('GET', `/vendor/bookings/${b.id}`, undefined, vendorToken)).statusCode, 404);
    assert.equal((await call('PATCH', `/vendor/bookings/${b.id}/accept`, {}, vendorToken)).statusCode, 409);
    assert.equal((await ok('GET', '/vendor/bookings/counts', undefined, vendorToken)).all, 0);
    assert.equal((await ok('GET', '/admin/bookings', undefined, adminToken)).length, 0);
    assert.deepEqual(await types(vendorToken), []);
    assert.equal((await ok('GET', '/bookings?tab=upcoming', undefined, custA)).length, 1);

    assert.equal((await call('POST', `/bookings/${b.id}/pay`, {}, custB)).statusCode, 404); // someone else's
    assert.equal((await call('POST', `/bookings/${b.id}/payment/check`, {}, custB)).statusCode, 404);
    const [one, two] = await Promise.all([1, 2].map(() => ok('POST', `/bookings/${b.id}/pay`, {}, custA)));
    assert.equal(one.clientSecret, two.clientSecret); // two taps, one payment
    assert.equal(one.amount, TOTAL);
    assert.equal(fake.intents.get(one.clientSecret.split('_secret_')[0]).amount, 21060);
    assert.equal((await check(b.id)).status, 'payment_pending'); // not paid yet
    fake.pay(one.clientSecret);
    await Promise.all([check(b.id), check(b.id), settleAll()]);
    const paid = await mine(b.id);
    assert.deepEqual([paid.status, paid.paymentStatus, paid.paidWith], ['pending', 'paid', 'card']);
    assert.equal(await vendorHas(b.id), true);
    assert.deepEqual(await types(vendorToken), ['booking_new']);
    assert.deepEqual((await types(custA)).sort(), ['booking_placed', 'payment_received']);
    assert.equal((await call('POST', `/bookings/${b.id}/pay`, {}, custA)).statusCode, 409);
    assert.equal(fake.refunds.length, 0);
  });

  it('refund in full: rejected by the vendor, cancelled by the customer or the admin', async () => {
    const cancel: [string, (id: string) => Promise<any>][] = [
      ['11:00', (id) => ok('PATCH', `/vendor/bookings/${id}/reject`, {}, vendorToken)],
      ['12:00', (id) => ok('PATCH', `/bookings/${id}/cancel`, {}, custA)],
      ['14:00', (id) => ok('PATCH', `/admin/bookings/${id}/cancel`, { reason: 'No staff' }, adminToken)],
    ];
    for (const [time, stop] of cancel) {
      const b = await book(time, 'card');
      const intent = await pay(b.id);
      await check(b.id);
      const before = fake.refunds.length;
      const after = await stop(b.id);
      assert.deepEqual([after.status, after.paymentStatus], ['cancelled', 'refunded']);
      await settleAll();
      assert.deepEqual(fake.refunds.slice(before), [{ payment_intent: intent.id }]);
      assert.equal(await freeAt(time), true);
      // restarted by the admin: the money went back, so it is paid after the service
      if (time === '14:00') {
        const again = await ok('PATCH', `/admin/bookings/${b.id}/restart`, {}, adminToken);
        assert.deepEqual([again.status, again.paymentStatus, again.paymentMethod], ['pending', 'pending', 'after_service']);
        await ok('PATCH', `/bookings/${b.id}/cancel`, {}, custA);
      }
    }
  });

  it('a refund that cannot reach Stripe is tried again; one that Stripe refuses goes to the admins', async () => {
    const b = await book('11:00', 'card');
    await pay(b.id);
    await check(b.id);
    fake.state.refundError = new Error('network down');
    assert.equal((await ok('PATCH', `/bookings/${b.id}/cancel`, {}, custA)).paymentStatus, 'paid'); // cancelled, refund still to come
    assert.equal((await call('PATCH', `/admin/bookings/${b.id}/restart`, {}, adminToken)).statusCode, 409);
    fake.state.refundError = null;
    await settleAll();
    assert.equal((await mine(b.id)).paymentStatus, 'refunded');

    const c = await book('11:00', 'card');
    await pay(c.id);
    await check(c.id);
    fake.state.refundError = Object.assign(new Error('too old'), { type: 'StripeInvalidRequestError' });
    await ok('PATCH', `/bookings/${c.id}/cancel`, {}, custA);
    await settleAll();
    fake.state.refundError = null;
    assert.equal((await types(adminToken)).filter((t: string) => t === 'payment_problem').length, 1);
  });

  it('leaving the payment form frees the time; paying at that very moment is refunded; the same order can be tried again', async () => {
    const headers = { 'idempotency-key': 'same-order' };
    const place = async () => (await app.inject({ method: 'POST', url: '/api/v1/bookings', payload: order('12:00', 'card'), headers: { ...headers, authorization: `Bearer ${custA}` } })).json();
    const b = await place();
    const { clientSecret } = await ok('POST', `/bookings/${b.id}/pay`, {}, custA);
    await ok('PATCH', `/bookings/${b.id}/cancel`, {}, custA);
    assert.equal(fake.intents.get(clientSecret.split('_secret_')[0]).status, 'canceled');
    assert.equal(await freeAt('12:00'), true);
    assert.equal(await vendorHas(b.id), false);
    assert.equal((await ok('GET', '/bookings?tab=previous&limit=50', undefined, custA)).some((x: any) => x.id === b.id), false);

    const again = await place();
    assert.notEqual(again.id, b.id);
    const before = fake.refunds.length;
    await pay(again.id);
    await ok('PATCH', `/bookings/${again.id}/cancel`, {}, custA);
    assert.equal(fake.refunds.length, before + 1);
    assert.equal(await vendorHas(again.id), false);
  });

  it('not paid in time: cancelled, unless Stripe says it was paid', async () => {
    const late = await book('15:00', 'card');
    const paid = await book('16:00', 'card');
    const never = await book('17:00', 'card');
    const { clientSecret } = await ok('POST', `/bookings/${late.id}/pay`, {}, custA);
    await pay(paid.id); // the app was closed before it could tell us
    await pool.query("UPDATE bookings SET created_at = created_at - interval '31 minutes' WHERE id = ANY ($1)", [[late.id, paid.id, never.id]]);
    await pool.query("UPDATE payments SET created_at = created_at - interval '31 minutes' WHERE booking_id = ANY ($1)", [[late.id, paid.id]]);
    assert.equal((await call('POST', `/bookings/${late.id}/pay`, {}, custA)).statusCode, 409);
    await settleAll();
    await pool.query('SELECT fn_bookings_expire_unpaid()');
    assert.deepEqual([(await mine(late.id)).status, (await mine(paid.id)).status, (await mine(never.id)).status], ['cancelled', 'pending', 'cancelled']);
    assert.throws(() => fake.pay(clientSecret));
    assert.equal(await freeAt('15:00'), true);
    await ok('PATCH', `/bookings/${paid.id}/cancel`, {}, custA);
  });

  it("Stripe's messages: only with a valid signature; repeated ones change nothing", async () => {
    const send = (event: unknown, secret = 'whsec_test') => {
      const payload = JSON.stringify(event);
      return app.inject({ method: 'POST', url: '/api/v1/payments/webhook', payload, headers: { 'content-type': 'application/json', 'stripe-signature': new Stripe('sk_test_x').webhooks.generateTestHeaderString({ payload, secret }) } });
    };
    const b = await book('11:00', 'card');
    const intent = await pay(b.id);
    const event = { id: 'evt_1', object: 'event', type: 'payment_intent.succeeded', data: { object: intent } };
    assert.equal((await send(event, 'whsec_wrong')).statusCode, 400);
    assert.equal((await mine(b.id)).status, 'payment_pending');
    assert.equal((await send({ ...event, data: { object: { ...intent, amount_received: 100 } } })).statusCode, 200); // a wrong amount never counts as paid
    assert.equal((await mine(b.id)).status, 'payment_pending');
    for (let i = 0; i < 2; i++) assert.equal((await send(event)).statusCode, 200);
    assert.equal((await mine(b.id)).status, 'pending');
    assert.equal((await send({ id: 'evt_2', object: 'event', type: 'payment_intent.succeeded', data: { object: { ...intent, id: 'pi_unknown' } } })).statusCode, 200);
    // refunded by hand in the Stripe dashboard
    assert.equal((await send({ id: 'evt_3', object: 'event', type: 'charge.refunded', data: { object: { refunded: true, payment_intent: intent.id } } })).statusCode, 200);
    assert.equal((await mine(b.id)).paymentStatus, 'refunded');
    await ok('PATCH', `/bookings/${b.id}/cancel`, {}, custA);
  });

  it('after the service: cash recorded by the vendor or service boy, or by card in the app', async () => {
    const cash = await book('11:00');
    assert.deepEqual([cash.status, cash.paymentMethod], ['pending', 'after_service']);
    assert.equal((await call('POST', `/bookings/${cash.id}/pay`, {}, custA)).statusCode, 409); // the job is not done
    assert.equal((await call('PATCH', `/vendor/bookings/${cash.id}/cash-received`, {}, vendorToken)).statusCode, 409);
    assert.equal((await finish(cash.id)).amountToCollect, TOTAL);
    await ok('POST', `/bookings/${cash.id}/pay`, {}, custA); // opened, then paid in cash after all
    const job = await ok('PATCH', `/service-boy/jobs/${cash.id}/cash-received`, {}, boyToken);
    assert.deepEqual([job.paymentStatus, job.paidWith, job.amountToCollect], ['paid', 'cash', 0]);
    assert.equal((await call('PATCH', `/vendor/bookings/${cash.id}/cash-received`, {}, vendorToken)).statusCode, 409);
    const [{ rows: open }] = [await pool.query("SELECT 1 FROM payments WHERE booking_id = $1 AND status = 'pending'", [cash.id])];
    assert.equal(open.length, 0); // the card payment was closed

    const card = await book('12:00');
    await finish(card.id);
    await pay(card.id);
    assert.deepEqual([(await check(card.id)).paymentStatus, (await mine(card.id)).paidWith], ['paid', 'card']);
    assert.ok((await types(vendorToken)).includes('payment_received'));

    // paid twice (card completed while cash was taken): the card payment goes back
    const both = await book('14:00');
    await finish(both.id);
    await pay(both.id);
    const before = fake.refunds.length;
    assert.equal((await ok('PATCH', `/vendor/bookings/${both.id}/cash-received`, {}, vendorToken)).paymentStatus, 'paid');
    assert.equal(fake.refunds.length, before + 1);
    assert.deepEqual([(await mine(both.id)).paymentStatus, (await mine(both.id)).paidWith], ['paid', 'cash']);
  });

  it('who owes whom: card money to the vendor, commission of cash jobs to Vega; the admin records the payment', async () => {
    await finish(paidId); // paid by card when booking
    const later = await book('15:00');
    await finish(later.id); // not paid yet
    const share = 190 * 0.85;
    const balanceOf = async () => (await ok('GET', '/admin/vendor-balances', undefined, adminToken)).find((v: any) => v.vendorId === vendorId);
    const b = await balanceOf();
    assert.deepEqual([b.cardJobs, b.cardAmount, b.cashJobs, b.cashAmount, b.unpaidJobs, b.unpaidAmount], [2, share * 2, 2, 98.2, 1, TOTAL]); // 2 x (210.60 - 161.50)
    assert.equal(b.balance, 224.8);
    assert.equal((await ok('GET', '/vendor/earnings?period=all', undefined, vendorToken)).balance.balance, 224.8);
    const settle = (amount: number, token = adminToken) => call('POST', `/admin/vendors/${vendorId}/settle`, { amount }, token);
    assert.equal((await settle(224.8, vendorToken)).statusCode, 403);
    assert.equal((await settle(100)).statusCode, 409);
    assert.equal((await settle(224.8)).statusCode, 200);
    assert.equal((await settle(0)).statusCode, 409); // nothing left
    const after = await balanceOf();
    assert.deepEqual([after.balance, after.unpaidJobs, Boolean(after.lastSettledAt)], [0, 1, true]);
    assert.ok((await types(vendorToken)).includes('payment_settled'));
    await ok('PATCH', `/vendor/bookings/${later.id}/cash-received`, {}, vendorToken);
    assert.equal((await balanceOf()).balance, -49.1); // now the vendor owes Vega
  });
});
