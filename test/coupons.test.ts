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

describe('coupons: made by the admin, used by customers', () => {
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

  const order = (time: string, couponCode?: string, paymentMethod?: string) => ({ category: 'home', selections, vendorId, scheduledAt: at(time), address: { line: '1 Main St', city: 'New York' }, ...(couponCode ? { couponCode } : {}), ...(paymentMethod ? { paymentMethod } : {}) });
  const ok = async (...a: Parameters<typeof call>) => {
    const r = await call(...a);
    assert.ok(r.statusCode < 300, `${a[0]} ${a[1]} -> ${r.statusCode} ${r.body}`);
    return r.json();
  };
  const book = (time: string, coupon?: string, token = custA, method?: string) => ok('POST', '/bookings', order(time, coupon, method), token);
  const pay = async (id: string) => fake.pay((await ok('POST', `/bookings/${id}/pay`, {}, custA)).clientSecret);
  const check = (id: string) => ok('POST', `/bookings/${id}/payment/check`, {}, custA);
  const finish = async (id: string) => {
    await ok('PATCH', `/vendor/bookings/${id}/accept`, {}, vendorToken);
    await ok('PATCH', `/vendor/bookings/${id}/assign`, { serviceBoyId: boyId }, vendorToken);
    await ok('PATCH', `/service-boy/jobs/${id}/accept`, {}, boyToken);
    for (const status of ['on_way', 'arrived', 'in_progress']) await ok('PATCH', `/service-boy/jobs/${id}/status`, { status }, boyToken);
    return ok('PATCH', `/service-boy/jobs/${id}/complete`, {}, boyToken);
  };
  const inDays = (n: number) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
  const coupon = (code: string, more: object = {}) => ({ code, title: `Offer ${code}`, discountType: 'percent', value: 20, expiresOn: inDays(30), ...more });
  const add = (code: string, more?: object) => ok('POST', '/admin/coupons', coupon(code, more), adminToken);
  const apply = (couponCode: string, token = custA) => call('POST', '/bookings/coupon', { couponCode, category: 'home', selections, vendorId }, token);
  const refused = async (code: string, message: RegExp, token = custA) => {
    const r = await apply(code, token);
    assert.ok([404, 409].includes(r.statusCode), r.body);
    assert.match(r.json().message, message);
    assert.match((await call('POST', '/bookings', order('17:00', code), token)).json().message, message); // booking checks the same
  };
  const cancel = (id: string, token = custA) => ok('PATCH', `/bookings/${id}/cancel`, {}, token);
  const adminView = async (code: string) => (await ok('GET', '/admin/coupons', undefined, adminToken)).find((c: any) => c.code === code);

  it('only admins make coupons; wrong ones are refused', async () => {
    enableCards();
    assert.equal((await call('POST', '/admin/coupons', coupon('NOPE'), custA)).statusCode, 403);
    assert.equal((await call('GET', '/admin/coupons', undefined, vendorToken)).statusCode, 403);
    for (const bad of [{ code: 'A B' }, { value: 101 }, { value: 0 }, { value: -5 }, { expiresOn: undefined }, { expiresOn: inDays(-1) }, { startsOn: inDays(5), expiresOn: inDays(4) }, { usageLimit: 0 }, { title: ' ' }]) {
      assert.equal((await call('POST', '/admin/coupons', coupon('BAD', bad), adminToken)).statusCode, 400, JSON.stringify(bad));
    }
    const c = await add('welcome20', { maxDiscount: 30 });
    assert.deepEqual([c.code, c.state, c.used, c.perUserLimit, c.expiresOn, c.isPublic], ['WELCOME20', 'active', 0, 1, inDays(30), true]);
    assert.equal((await call('POST', '/admin/coupons', coupon('Welcome20'), adminToken)).statusCode, 409);
  });

  it('the price: discount before tax, highest discount, fixed amount, never below $1', async () => {
    const q = (await apply(' welcome20 ')).json(); // 20% of 190 = 38, at most 30
    assert.deepEqual([q.servicePrice, q.discount, q.platformFee, q.tax, q.total, q.couponCode], [190, 30, 5, 13.2, 178.2, 'WELCOME20']);
    assert.equal(Math.round(q.lines.reduce((a: number, l: any) => a + l.amount, 0) * 100) / 100, q.total);
    await add('TENOFF', { discountType: 'fixed', value: 10 });
    assert.equal((await apply('TENOFF')).json().total, 199.8);
    await add('HUGE', { discountType: 'fixed', value: 5000, isPublic: false });
    assert.deepEqual([(await apply('HUGE')).json().discount, (await apply('HUGE')).json().total], [190, 5.4]);
    await ok('PUT', '/admin/settings', { platformFee: 0 }, adminToken);
    assert.equal((await apply('HUGE')).json().total, 1.08);
    await ok('PUT', '/admin/settings', { platformFee: 5 }, adminToken);
    assert.equal((await call('POST', '/bookings/coupon', { couponCode: 'HUGE', category: 'home', selections, vendorId })).statusCode, 401);
  });

  it('once per customer; a cancelled booking gives it back; sending the booking again is not a second use', async () => {
    const headers = { 'idempotency-key': 'coupon-order', authorization: `Bearer ${custA}` };
    const send = async () => (await app.inject({ method: 'POST', url: '/api/v1/bookings', payload: order('10:00', 'WELCOME20'), headers })).json();
    const b = await send();
    assert.deepEqual([b.totalAmount, b.couponCode, b.priceBreakdown.discount, b.priceBreakdown.total], [178.2, 'WELCOME20', 30, 178.2]);
    assert.equal((await send()).id, b.id);
    await refused('welcome20', /already used/);
    const codes = async (path: string, token?: string) => (await ok('GET', path, undefined, token)).map((c: any) => c.code);
    assert.deepEqual(await codes('/me/coupons', custA), ['TENOFF']); // the used one is gone, the secret one never shown
    assert.deepEqual((await codes('/me/coupons', custB)).sort(), ['TENOFF', 'WELCOME20']);
    assert.deepEqual((await codes('/coupons')).sort(), ['TENOFF', 'WELCOME20']);
    assert.deepEqual([(await adminView('WELCOME20')).used, (await adminView('WELCOME20')).discountGiven], [1, 30]);
    assert.equal((await apply('WELCOME20', custB)).statusCode, 200);
    await cancel(b.id);
    assert.equal((await apply('WELCOME20')).statusCode, 200);
    assert.equal((await adminView('WELCOME20')).used, 0);
  });

  it('two bookings at the same moment cannot share the last use', async () => {
    await add('LASTONE', { usageLimit: 1 });
    // two customers, and one customer twice
    const both = await Promise.all([call('POST', '/bookings', order('11:00', 'LASTONE'), custA), call('POST', '/bookings', order('12:00', 'LASTONE'), custB)]);
    assert.deepEqual(both.map((r) => r.statusCode).sort(), [201, 409]);
    const won = both.findIndex((r) => r.statusCode === 201);
    await refused('LASTONE', won === 0 ? /used up/ : /already used/, custB);
    assert.equal((await adminView('LASTONE')).state, 'used_up');
    await cancel(both[won].json().id, won === 0 ? custA : custB);
    const twice = await Promise.all(['11:00', '12:00'].map((t) => call('POST', '/bookings', order(t, 'TENOFF'), custA)));
    assert.deepEqual(twice.map((r) => r.statusCode).sort(), [201, 409]);
    await cancel(twice.find((r) => r.statusCode === 201)!.json().id);
  });

  it('dates, minimum price, category, switched off and deleted', async () => {
    const other = (await ok('GET', '/categories')).find((c: any) => c.name === 'Car Cleaning').id;
    await add('LATER', { startsOn: inDays(3) });
    await refused('LATER', /not valid/);
    await add('BIGONLY', { minOrder: 500 });
    await refused('BIGONLY', /at least \$500\.00/);
    await add('CARS', { categoryId: other });
    await refused('CARS', /only for Car Cleaning/);
    await refused('UNKNOWN', /not valid/);
    const ending = await add('ENDING', { expiresOn: inDays(0) });
    assert.equal((await apply('ENDING')).statusCode, 200); // the last day still counts
    await pool.query("UPDATE promotions SET valid_from = now() - interval '9 days', valid_to = now() - interval '1 second' WHERE id = $1", [ending.id]);
    await refused('ENDING', /expired/);
    assert.equal((await adminView('ENDING')).state, 'expired');
    const back = await ok('PUT', `/admin/coupons/${ending.id}`, coupon('ENDING', { expiresOn: inDays(2), value: 50 }), adminToken);
    assert.deepEqual([back.state, (await apply('ENDING')).json().discount], ['active', 95]);
    await ok('PUT', `/admin/coupons/${ending.id}`, coupon('ENDING', { isActive: false }), adminToken);
    await refused('ENDING', /not valid/);
    await ok('DELETE', `/admin/coupons/${ending.id}`, undefined, adminToken);
    assert.equal((await call('DELETE', `/admin/coupons/${ending.id}`, undefined, adminToken)).statusCode, 404);
    await add('ENDING'); // the code is free again
  });

  it('card: Stripe charges the discounted price, and an unpaid try gives the coupon back', async () => {
    const left = await book('14:00', 'WELCOME20', custA, 'card');
    await refused('WELCOME20', /already used/); // held while the customer pays
    await cancel(left.id);
    const b = await book('14:00', 'WELCOME20', custA, 'card');
    const { clientSecret, amount } = await ok('POST', `/bookings/${b.id}/pay`, {}, custA);
    assert.equal(amount, 178.2);
    assert.equal(fake.pay(clientSecret).amount, 17820);
    assert.equal((await check(b.id)).paymentStatus, 'paid');
    assert.equal((await ok('PATCH', `/vendor/bookings/${b.id}/reject`, {}, vendorToken)).paymentStatus, 'refunded');
    assert.equal((await apply('WELCOME20')).statusCode, 200);
  });

  it('Vega pays for the discount: the vendor earns the same, also for cash', async () => {
    const card = await book('15:00', 'WELCOME20', custA, 'card');
    await pay(card.id);
    await check(card.id);
    await finish(card.id);
    const cash = await book('16:00', 'HUGE', custA);
    const job = await finish(cash.id);
    assert.equal(job.amountToCollect, 5.4);
    await ok('PATCH', `/service-boy/jobs/${cash.id}/cash-received`, {}, boyToken);
    const { balance, net } = await ok('GET', '/vendor/earnings?period=all', undefined, vendorToken);
    assert.equal(net, 2 * 161.5); // 85% of the full 190, twice
    // the customer gave the vendor 5.40 in cash; Vega owes the rest of both shares
    assert.equal(balance.balance, Math.round((2 * 161.5 - 5.4) * 100) / 100);
  });
});
