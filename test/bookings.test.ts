// Bookings core: pricing, quote, slots, place booking, vendor accept/reject/assign, service-boy job flow, admin list.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import EmbeddedPostgres from 'embedded-postgres';
import type { FastifyInstance } from 'fastify';
import { applySql } from '../scripts/apply-sql';
import { stopPostgres } from '../scripts/stop-postgres';

const port = 6800 + Math.floor(Math.random() * 300);
const dataDir = mkdtempSync(path.join(tmpdir(), 'vega-pg4-'));
const pg = new EmbeddedPostgres({ databaseDir: dataDir, user: 'postgres', password: 'postgres', port, persistent: false });

let app: FastifyInstance;
let pool: typeof import('../src/db/pg').pool;

type M = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
const call = (method: M, url: string, payload?: unknown, token?: string, headers: Record<string, string> = {}) =>
  app.inject({
    method,
    url: `/api/v1${url}`,
    payload: payload as object,
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
  });

const stamp = Date.now();
const password = 'Password123!';
const day = new Date(Date.now() + 36 * 3600 * 1000).toISOString().slice(0, 10); // ~tomorrow (UTC, the default platform time zone)
const at = (hhmm: string) => `${day}T${hhmm}:00.000Z`;

let adminToken = '', vendorToken = '', custA = '', custB = '', boy1Token = '', boy2Token = '';
let areaId = '', otherArea = '', homeCat = '', vendorId = '', boy1Id = '', boy2Id = '';
let b1 = '', b2 = '', b4 = '';

const home = {
  category: 'home',
  selections: { cleaningType: 'standard', bedrooms: '1', bathrooms: '1', footage: 'standard', extras: [] as string[] },
};
const order = (time: string, extra: Record<string, unknown> = {}) => ({
  ...home,
  vendorId,
  scheduledAt: at(time),
  address: { line: '123 Main St, Apt 4B', city: 'New York', state: 'NY', latitude: 40.7, longitude: -74 },
  instructions: 'Ring the bell',
  ...extra,
});

describe('bookings core', () => {
  before(async () => {
    await pg.initialise();
    await pg.start();
    await pg.createDatabase('vega');
    const url = `postgresql://postgres:postgres@localhost:${port}/vega`;
    await applySql(url);
    process.env.NODE_ENV = 'test';
    process.env.DATABASE_URL = url;
    process.env.JWT_ACCESS_SECRET = 'test-secret-test-secret-test-secret-12';
    const { buildApp } = await import('../src/app');
    const db = await import('../src/db/pg');
    const { hashPassword } = await import('../src/utils/crypto');
    pool = db.pool;
    app = await buildApp();
    await db.one('fn_user_create', [`admin${stamp}@example.com`, await hashPassword(password), 'Admin', null, 'admin', null, null, true, false]);
    adminToken = (await call('POST', '/auth/login', { email: `admin${stamp}@example.com`, password })).json().token;

    homeCat = (await call('GET', '/categories')).json().find((c: any) => c.name === 'Home Cleaning').id;
    areaId = (await call('POST', '/admin/areas', { name: 'Manhattan', city: 'New York', state: 'NY' }, adminToken)).json().id;
    otherArea = (await call('POST', '/admin/areas', { name: 'Elsewhere', city: 'Boston', state: 'MA' }, adminToken)).json().id;
    const v = await call('POST', '/admin/vendors', {
      ownerName: 'Vee', email: `v${stamp}@example.com`, phone: '5551234567', businessName: 'Sparkle', categoryIds: [homeCat], areaIds: [areaId], temporaryPassword: 'Temp1234ab',
    }, adminToken);
    vendorId = v.json().vendor.id;
    vendorToken = (await call('POST', '/auth/login', { email: `v${stamp}@example.com`, password: 'Temp1234ab' })).json().token;

    for (const n of [1, 2]) {
      const boy = await call('POST', '/vendor/service-boys', { name: `Boy ${n}`, email: `boy${n}-${stamp}@example.com`, phone: `55599900${n}0` }, vendorToken);
      const login = await call('POST', '/auth/login', { email: `boy${n}-${stamp}@example.com`, password: boy.json().temporaryPassword });
      await call('PATCH', '/service-boy/status', { isOnline: true }, login.json().token);
      if (n === 1) { boy1Id = boy.json().id; boy1Token = login.json().token; } else { boy2Id = boy.json().id; boy2Token = login.json().token; }
    }
    custA = (await call('POST', '/auth/register', { email: `a${stamp}@example.com`, password, name: 'Customer A', phone: '5550001111' })).json().token;
    custB = (await call('POST', '/auth/register', { email: `b${stamp}@example.com`, password, name: 'Customer B' })).json().token;
  });
  after(async () => {
    await app?.close();
    await pool?.end();
    await stopPostgres(pg, dataDir);
    // a slow Postgres shutdown must not keep the test process alive
    setTimeout(() => process.exit(process.exitCode ?? 0), 1500).unref();
  });

  it('prices come from the server (USD) so the screens do not hard-code them', async () => {
    const p = (await call('GET', '/pricing/home')).json();
    assert.equal(p.currency, 'USD');
    assert.equal(p.serviceBase, 190);
    const fields = Object.fromEntries(p.fields.map((f: any) => [f.field, f]));
    assert.deepEqual(Object.keys(fields).sort(), ['bathrooms', 'bedrooms', 'cleaningType', 'extras', 'footage']);
    assert.equal(fields.cleaningType.options.find((o: any) => o.key === 'deep').value, 1.75);
    assert.equal(fields.extras.kind, 'multiple');
    assert.equal((await call('GET', '/pricing/car')).json().serviceBase, 85);
    assert.equal((await call('GET', '/pricing/office')).json().serviceBase, 170);
    assert.equal((await call('GET', '/pricing/garden')).statusCode, 400);
  });

  it('quote: same formula as pricing.ts (base x multiplier + surcharges + extras, + 8% tax)', async () => {
    const q = async (body: unknown) => call('POST', '/bookings/quote', body, custA);
    // 190; tax 15.20; total 205.20
    const std = (await q(home)).json();
    assert.equal(std.quote.servicePrice, 190);
    assert.equal(std.quote.tax, 15.2);
    assert.equal(std.quote.total, 205.2);
    assert.equal(std.quote.serviceName, 'Standard Cleaning');
    assert.deepEqual(std.quote.lines.map((l: any) => l.kind), ['base', 'tax']);
    assert.equal(std.vendors.length, 1);
    assert.equal(std.vendors[0].businessName, 'Sparkle');
    assert.equal(std.vendors[0].name, 'Sparkle'); // = businessName
    assert.equal(std.vendors[0].price, std.vendors[0].quote.servicePrice);
    assert.equal(std.vendors[0].badge, null); // one vendor, no reviews yet: nothing to rank
    assert.equal(std.vendors[0].isAvailable, true);
    assert.equal(std.vendors[0].isOpen, true);

    // deep 190*1.75=332.5 + 20 (2 BR) + 15 (2 BA) + 50 (large) + 20 (oven) = 437.50; tax 35.00; total 472.50
    const deep = (await q({ category: 'home', selections: { cleaningType: 'deep', bedrooms: '2', bathrooms: '2', footage: 'large', extras: ['oven'] } })).json();
    assert.equal(deep.quote.servicePrice, 437.5);
    assert.equal(deep.quote.tax, 35);
    assert.equal(deep.quote.total, 472.5);
    assert.equal(deep.quote.serviceDetails, '2 Bedrooms, 2 Bathrooms, Large (2,500 - 4,000 sq. ft.) • Extras: Inside Oven');

    // car (as the screens): Full Cleaning $79 x SUV 1.35 = 106.65; + 8% tax 8.53 = 115.18
    const car = (await q({ category: 'car', selections: { carType: 'suv', serviceType: 'full', extras: [] } })).json();
    assert.equal(car.quote.servicePrice, 106.65);
    assert.equal(car.quote.total, 115.18);
    assert.equal(car.vendors.length, 0); // no vendor offers Car Cleaning

    assert.equal((await q({ category: 'office', selections: { size: 'enterprise', serviceType: 'standard', extras: [] } })).json().code, 'QUOTE_REQUIRED');
    assert.equal((await q({ category: 'home', selections: { ...home.selections, bedrooms: '9' } })).json().code, 'INVALID_OPTION');
    assert.equal((await q({ category: 'home', selections: { ...home.selections, extras: ['piano'] } })).statusCode, 400);
    // area filter: the vendor only serves Manhattan
    assert.equal((await q({ ...home, areaId })).json().vendors.length, 1);
    assert.equal((await q({ ...home, areaId: otherArea })).json().vendors.length, 0);
    assert.equal((await call('POST', '/bookings/quote', home)).statusCode, 200); // quotes are public (guests can compare prices)
    assert.equal((await call('POST', '/bookings/quote', home, vendorToken)).statusCode, 200);
  });

  it('availability: slots of the day, past days are closed', async () => {
    const slots = (await call('GET', `/vendors/${vendorId}/availability?date=${day}`)).json();
    assert.deepEqual(slots.map((s: any) => s.slot), ['09:00', '10:00', '11:00', '12:00', '14:00', '15:00', '16:00', '17:00']);
    assert.ok(slots.every((s: any) => s.available));
    const past = (await call('GET', `/vendors/${vendorId}/availability?date=2020-01-01`)).json();
    assert.ok(past.every((s: any) => !s.available));
    assert.equal((await call('GET', `/vendors/${vendorId}/availability?date=tomorrow`)).statusCode, 400);
  });

  it('place a booking: server prices it, id is VOP########, starts as pending', async () => {
    const r = await call('POST', '/bookings', order('10:00'), custA, { 'idempotency-key': `k-${stamp}` });
    assert.equal(r.statusCode, 201, r.body);
    const b = r.json();
    assert.match(b.bookingId, /^VOP\d{8}$/);
    assert.equal(b.status, 'pending');
    assert.equal(b.amount, 205.2);
    assert.equal(b.paymentStatus, 'pending');
    assert.equal(b.scheduledDate, day);
    assert.equal(b.scheduledTime, '10:00 AM');
    assert.equal(b.address, '123 Main St, Apt 4B, New York, NY'); // complete, for whoever goes there
    assert.equal(b.vendorName, 'Sparkle');
    assert.equal(b.serviceBoyName, undefined);
    assert.equal(b.categoryName, 'Home Cleaning');
    assert.equal(b.finalAmount, 205.2);
    assert.equal(b.city, 'New York');
    assert.equal(b.notes, b.instructions);
    assert.deepEqual(b.priceBreakdown, { servicePrice: 190, discount: 0, platformFee: 0, taxRate: 0.08, tax: 15.2, total: 205.2 });
    b1 = b.id;
    // a retry with the same Idempotency-Key does not create a second booking
    const again = await call('POST', '/bookings', order('10:00'), custA, { 'idempotency-key': `k-${stamp}` });
    assert.equal(again.json().id, b1);
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM bookings')).rows[0].n, 1);
  });

  it('rejects bad bookings', async () => {
    assert.equal((await call('POST', '/bookings', order('10:30'), custA)).json().message, 'Please choose one of the available time slots');
    assert.equal((await call('POST', '/bookings', { ...order('10:00'), scheduledAt: '2020-01-01T10:00:00.000Z' }, custA)).json().message, 'Please choose a future time slot');
    assert.equal((await call('POST', '/bookings', { ...order('11:00'), category: 'car', selections: { carType: 'suv', serviceType: 'full', extras: [] } }, custA)).json().message, 'This vendor does not offer the selected service');
    assert.equal((await call('POST', '/bookings', order('11:00', { vendorId: '11111111-1111-4111-8111-111111111111' }), custA)).statusCode, 400);
    assert.equal((await call('POST', '/bookings', order('11:00', { address: { line: '' } }), custA)).statusCode, 400);
    assert.equal((await call('POST', '/bookings', order('11:00', { address: undefined }), custA)).statusCode, 400);
  });

  it('a slot holds as many bookings as the vendor has active service boys', async () => {
    const second = await call('POST', '/bookings', order('10:00'), custA);
    assert.equal(second.statusCode, 201);
    b2 = second.json().id;
    const third = await call('POST', '/bookings', order('10:00'), custB);
    assert.equal(third.statusCode, 409);
    assert.equal(third.json().message, 'That time slot is no longer available');
    const slots = (await call('GET', `/vendors/${vendorId}/availability?date=${day}`)).json();
    assert.equal(slots.find((s: any) => s.slot === '10:00').available, false);
    assert.equal(slots.find((s: any) => s.slot === '11:00').available, true);
  });

  it('customers only see their own bookings (Upcoming / Previous tabs)', async () => {
    const mine = (await call('GET', '/bookings?tab=upcoming', undefined, custA)).json();
    assert.equal(mine.length, 2);
    assert.equal((await call('GET', '/bookings?tab=previous', undefined, custA)).json().length, 0);
    assert.equal((await call('GET', '/bookings', undefined, custB)).json().length, 0);
    assert.equal((await call('GET', `/bookings/${b1}`, undefined, custA)).statusCode, 200);
    assert.equal((await call('GET', `/bookings/${b1}`, undefined, custB)).statusCode, 404);
  });

  it('vendor: list, counts, accept; cannot assign before accepting', async () => {
    const pending = (await call('GET', '/vendor/bookings?status=pending', undefined, vendorToken)).json();
    assert.equal(pending.length, 2);
    assert.ok(pending[0].scheduledAt <= pending[1].scheduledAt); // the next one first
    assert.equal((await call('GET', '/vendor/bookings?status=active', undefined, vendorToken)).json().length, 0); // none confirmed yet
    assert.equal((await call('GET', '/vendor/bookings?status=pending,confirmed', undefined, vendorToken)).json().length, 2);
    assert.equal((await call('GET', '/vendor/bookings?status=bogus', undefined, vendorToken)).statusCode, 400);
    const counts = (await call('GET', '/vendor/bookings/counts', undefined, vendorToken)).json();
    assert.equal(counts.all, 2);
    assert.equal(counts.pending, 2);
    assert.equal((await call('PATCH', `/vendor/bookings/${b1}/assign`, { serviceBoyId: boy1Id }, vendorToken)).statusCode, 409);
    const ok = await call('PATCH', `/vendor/bookings/${b1}/accept`, {}, vendorToken);
    assert.equal(ok.json().status, 'confirmed');
    assert.equal((await call('PATCH', `/vendor/bookings/${b1}/accept`, {}, vendorToken)).statusCode, 409);
    await call('PATCH', `/vendor/bookings/${b2}/accept`, {}, vendorToken);
    assert.equal((await call('GET', `/vendor/bookings/${b1}`, undefined, custA)).statusCode, 403);
    assert.equal((await call('GET', '/vendor/bookings/counts', undefined, vendorToken)).json().confirmed, 2);
    assert.equal((await call('GET', '/vendor/bookings?status=active', undefined, vendorToken)).json().length, 2); // confirmed counts as active
    assert.equal((await call('GET', '/admin/bookings?status=active', undefined, adminToken)).json().length, 2);
    const confirmed = (await call('GET', `/vendor/bookings/${b1}`, undefined, vendorToken)).json();
    assert.ok(confirmed.confirmedAt, 'confirmedAt comes from the status history');
    assert.equal(confirmed.cancelledAt, undefined);
  });

  it('vendor assigns a service boy; a busy or foreign service boy is refused', async () => {
    const asg = await call('PATCH', `/vendor/bookings/${b1}/assign`, { serviceBoyId: boy1Id }, vendorToken);
    assert.equal(asg.statusCode, 200, asg.body);
    assert.equal(asg.json().status, 'assigned');
    assert.equal(asg.json().serviceBoyName, 'Boy 1');

    const list = (await call('GET', `/vendor/bookings/${b2}/assignable-service-boys`, undefined, vendorToken)).json();
    assert.deepEqual(list.map((x: any) => [x.name, x.availability]), [['Boy 1', 'busy'], ['Boy 2', 'available']]);
    assert.deepEqual(list.map((x: any) => x.isBusy), [true, false]);
    const busy = await call('PATCH', `/vendor/bookings/${b2}/assign`, { serviceBoyId: boy1Id }, vendorToken);
    assert.equal(busy.statusCode, 409);
    assert.equal(busy.json().message, 'This service boy is busy at that time');
    // offline = no new jobs, from the vendor or an admin
    await call('PATCH', '/service-boy/status', { isOnline: false }, boy2Token);
    const offline = await call('PATCH', `/vendor/bookings/${b2}/assign`, { serviceBoyId: boy2Id }, vendorToken);
    assert.equal(offline.statusCode, 409);
    assert.match(offline.json().message, /offline/);
    assert.match((await call('PATCH', `/admin/bookings/${b2}/reassign`, { serviceBoyId: boy2Id }, adminToken)).json().message, /offline/);
    await call('PATCH', '/service-boy/status', { isOnline: true }, boy2Token);
    assert.equal((await call('PATCH', `/vendor/bookings/${b2}/assign`, { serviceBoyId: '11111111-1111-4111-8111-111111111111' }, vendorToken)).statusCode, 404);
    assert.equal((await call('PATCH', `/vendor/bookings/${b2}/assign`, { serviceBoyId: boy2Id }, vendorToken)).json().status, 'assigned');
  });

  it('service boy job flow: new → accepted → on_way → arrived → in_progress → completed', async () => {
    const active = (await call('GET', '/service-boy/jobs/assigned', undefined, boy1Token)).json();
    assert.equal(active.length, 1);
    assert.equal(active[0].status, 'assigned'); // shown as "New"
    assert.equal(active[0].customerName, 'Customer A');
    assert.equal(active[0].scheduledTime, '10:00 AM');
    assert.equal(active[0].amount, 190);
    assert.equal(active[0].category, 'Home Cleaning');
    assert.equal(active[0].city, 'New York');
    assert.equal(active[0].distance, null); // no location sent yet

    const order_ = async (status: string) => call('PATCH', `/service-boy/jobs/${b1}/status`, { status }, boy1Token);
    assert.equal((await order_('on_way')).statusCode, 409); // must accept first
    assert.equal((await call('PATCH', `/service-boy/jobs/${b1}/accept`, {}, boy2Token)).statusCode, 404); // not their job
    const acc = await call('PATCH', `/service-boy/jobs/${b1}/accept`, {}, boy1Token);
    assert.equal(acc.json().status, 'accepted');
    assert.equal((await call('PATCH', `/service-boy/jobs/${b1}/accept`, {}, boy1Token)).statusCode, 409);
    assert.equal((await call('PATCH', `/service-boy/jobs/${b1}/decline`, {}, boy1Token)).statusCode, 409); // too late to decline
    assert.equal((await call('GET', `/bookings/${b1}`, undefined, custA)).json().status, 'assigned'); // customers see the booking status

    assert.equal((await order_('arrived')).statusCode, 409); // skipped on_way
    assert.equal((await order_('on_way')).json().status, 'on_way');
    assert.equal((await call('GET', `/bookings/${b1}`, undefined, custA)).json().status, 'on_way');

    await call('POST', '/service-boy/location', { latitude: 40.75, longitude: -73.99 }, boy1Token);
    const dist = (await call('GET', `/service-boy/jobs/${b1}`, undefined, boy1Token)).json();
    assert.ok(dist.distanceKm > 0 && dist.distanceKm < 15, `distance ${dist.distanceKm}`);
    assert.match(dist.distance, /^\d+(\.\d)? mi$/);
    assert.ok(parseFloat(dist.distance) < dist.distanceKm); // a mile is longer than a kilometer

    assert.equal((await call('PATCH', `/service-boy/jobs/${b1}/complete`, {}, boy1Token)).statusCode, 409); // not started
    assert.equal((await order_('in_progress')).statusCode, 409); // not arrived
    assert.equal((await order_('arrived')).json().status, 'arrived');
    assert.equal((await call('PATCH', `/service-boy/jobs/${b1}/status`, { status: 'started' }, boy1Token)).json().status, 'in_progress'); // alias
    const done = await call('PATCH', `/service-boy/jobs/${b1}/complete`, { notes: 'All good', signature: 'data:image/png;base64,AAAA' }, boy1Token);
    assert.equal(done.json().status, 'completed');

    assert.equal((await call('GET', '/service-boy/jobs/assigned', undefined, boy1Token)).json().length, 0);
    assert.equal((await call('GET', '/service-boy/jobs/completed', undefined, boy1Token)).json().length, 1);
    assert.equal((await call('GET', '/service-boy/profile', undefined, boy1Token)).json().completedJobs, 1);
    assert.equal((await call('GET', '/bookings?tab=previous', undefined, custA)).json()[0].status, 'completed');
    const all = (await call('GET', '/vendor/bookings', undefined, vendorToken)).json();
    assert.deepEqual(all.map((b: { id: string }) => b.id), [b2, b1]); // what is still to do comes before what is done
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM job_notes')).rows[0].n, 1);
    assert.ok((await pool.query('SELECT count(*)::int AS n FROM booking_events WHERE booking_id = $1', [b1])).rows[0].n >= 7);
  });

  it('decline sends the booking back to the vendor, who can assign someone else', async () => {
    const dec = await call('PATCH', `/service-boy/jobs/${b2}/decline`, {}, boy2Token);
    assert.equal(dec.statusCode, 200, dec.body);
    const afterDecline = (await call('GET', `/vendor/bookings/${b2}`, undefined, vendorToken)).json();
    assert.equal(afterDecline.status, 'confirmed');
    assert.equal(afterDecline.serviceBoyName, undefined);
    assert.equal((await call('GET', '/service-boy/jobs/assigned', undefined, boy2Token)).json().length, 0);
    const re = await call('PATCH', `/vendor/bookings/${b2}/assign`, { serviceBoyId: boy1Id }, vendorToken); // boy 1 finished the 10:00 job
    assert.equal(re.json().serviceBoyName, 'Boy 1');
  });

  it('vendor reject cancels the booking (reason optional); only pending can be rejected', async () => {
    const r = await call('POST', '/bookings', order('11:00'), custA);
    b4 = r.json().id;
    assert.equal((await call('PATCH', `/vendor/bookings/${b2}/reject`, {}, vendorToken)).statusCode, 409);
    const rej = await call('PATCH', `/vendor/bookings/${b4}/reject`, { reason: 'Fully booked' }, vendorToken);
    assert.equal(rej.json().status, 'cancelled');
    assert.equal(rej.json().cancelReason, 'Fully booked');
    assert.equal(rej.json().cancelledBy, 'vendor');
    assert.equal((await call('PATCH', `/vendor/bookings/${b4}/reject`, {}, vendorToken)).statusCode, 409);
    const prev = (await call('GET', '/bookings?tab=previous', undefined, custA)).json();
    assert.deepEqual(prev.map((b: any) => b.status).sort(), ['cancelled', 'completed']);
    // a cancelled booking frees its slot
    assert.equal((await call('GET', `/vendors/${vendorId}/availability?date=${day}`)).json().find((s: any) => s.slot === '11:00').available, true);
    // rejecting without a body works too (the screen has no reason box)
    const r2 = await call('POST', '/bookings', order('12:00'), custB);
    assert.equal(r2.statusCode, 201, r2.body);
    const rej2 = await call('PATCH', `/vendor/bookings/${r2.json().id}/reject`, undefined, vendorToken);
    assert.equal(rej2.json().status, 'cancelled', `${rej2.statusCode} ${rej2.body}`);
  });

  it('admin lists every booking with search and status filter', async () => {
    const all = (await call('GET', '/admin/bookings', undefined, adminToken)).json();
    assert.equal(all.length, 4);
    assert.equal((await call('GET', '/admin/bookings?status=completed', undefined, adminToken)).json().length, 1);
    assert.equal((await call('GET', '/admin/bookings?status=cancelled', undefined, adminToken)).json().length, 2);
    assert.equal((await call('GET', '/admin/bookings?search=customer%20b', undefined, adminToken)).json().length, 1);
    assert.equal((await call('GET', '/admin/bookings?search=standard', undefined, adminToken)).json().length, 4);
    assert.equal((await call('GET', `/admin/bookings/${b1}`, undefined, adminToken)).json().customerName, 'Customer A');
    assert.equal((await call('GET', '/admin/bookings', undefined, vendorToken)).statusCode, 403);
    assert.equal((await call('GET', '/admin/bookings?status=nonsense', undefined, adminToken)).statusCode, 400);
  });

  it('the vendor dashboard figures use real data (completed bookings and revenue)', async () => {
    const v = (await call('GET', '/vendor/profile', undefined, vendorToken)).json();
    assert.equal(v.totalBookings, 4);
    assert.equal(v.totalRevenue, 205.2);
    assert.equal(v.totalServiceBoys, 2);
  });

  it('vendor Home: stat cards and recent bookings come from real data', async () => {
    const d = (await call('GET', '/vendor/dashboard', undefined, vendorToken)).json();
    assert.equal(d.isStoreOpen, true);
    assert.equal(d.totalBookings, 4);
    assert.equal(d.pendingBookings, 0);
    assert.equal(d.completedBookings, 1);
    assert.equal(d.totalServiceBoys, 2);
    assert.equal(d.totalLocations, 1);
    assert.equal(d.totalServices, 0); // live services come from approved service requests
    assert.equal(d.todayBookings, 0); // the test bookings are tomorrow or later
    // b1 was completed just now. What the vendor earns: 190 without the 15% of the platform, and never the tax the customer paid
    const { net } = (await call('GET', '/vendor/earnings?period=today', undefined, vendorToken)).json();
    assert.deepEqual([net, d.todayRevenue, d.weekRevenue, d.totalRevenue], [161.5, 161.5, 161.5, 161.5]);
    assert.equal(d.averageRating, 0);
    assert.equal(d.recentBookings.length, 4);
    assert.equal(d.recentBookings[0].status, 'cancelled'); // newest first
    const stats = (await call('GET', '/vendor/stats', undefined, vendorToken)).json();
    assert.equal(stats.recentBookings, undefined);
    assert.equal(stats.totalRevenue, 161.5);
    assert.equal((await call('GET', '/vendor/stats')).statusCode, 401);
    assert.equal((await call('GET', '/vendor/stats', undefined, custA)).statusCode, 403);
  });

  it('service-boy Home stats', async () => {
    const s = (await call('GET', '/service-boy/stats', undefined, boy1Token)).json();
    assert.equal(s.totalJobs, 2); // b1 (completed) + b2 (reassigned, still new)
    assert.equal(s.completedJobs, 1);
    assert.equal(s.pendingJobs, 1);
    assert.equal(s.todayJobs, 0);
    assert.equal(s.todayCompleted, 1); // b1 was completed during this test run
    assert.equal(s.weekJobs, 1);
    assert.equal(s.monthJobs >= 1, true);
    assert.equal(s.averageRating, 0);
    assert.equal(s.onTimeRate, null);
    const s2 = (await call('GET', '/service-boy/stats', undefined, boy2Token)).json();
    assert.equal(s2.totalJobs, 0);
    assert.equal((await call('GET', '/service-boy/stats', undefined, vendorToken)).statusCode, 403);
  });

  it('closing the store hides the vendor and blocks new bookings; reopening restores it', async () => {
    const closed = await call('PATCH', '/vendor/store-status', { isOpen: false }, vendorToken);
    assert.equal(closed.statusCode, 200, closed.body);
    assert.equal(closed.json().isStoreOpen, false);
    assert.equal((await call('GET', '/vendor/dashboard', undefined, vendorToken)).json().isStoreOpen, false);
    assert.equal((await call('POST', '/bookings/quote', home, custA)).json().vendors.length, 0);
    const refused = await call('POST', '/bookings', order('14:00'), custA);
    assert.equal(refused.statusCode, 409);
    assert.equal(refused.json().message, 'This vendor is not accepting bookings right now');
    // existing bookings carry on
    assert.equal((await call('GET', `/vendor/bookings/${b2}`, undefined, vendorToken)).statusCode, 200);

    assert.equal((await call('PATCH', '/vendor/store-status', { isOpen: true }, vendorToken)).json().isStoreOpen, true);
    assert.equal((await call('POST', '/bookings/quote', home, custA)).json().vendors.length, 1);
    assert.equal((await call('POST', '/bookings', order('14:00'), custA)).statusCode, 201);
    assert.equal((await call('PATCH', '/vendor/store-status', { isOpen: 'yes' }, vendorToken)).statusCode, 400);
    assert.equal((await call('PATCH', '/vendor/store-status', {}, custA)).statusCode, 403);
  });
});
