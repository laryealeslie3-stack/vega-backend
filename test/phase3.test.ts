// Customer cancel / reschedule / rate, vendor reviews, admin dashboard + booking controls, vendor service edit / delete,
// service-boy location for the vendor, bulk pricing, admin settings, public vendor detail.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import EmbeddedPostgres from 'embedded-postgres';
import type { FastifyInstance } from 'fastify';
import { applySql } from '../scripts/apply-sql';

const port = 7200 + Math.floor(Math.random() * 300);
const dataDir = mkdtempSync(path.join(tmpdir(), 'vega-pg5-'));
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

let adminToken = '', vendorToken = '', custA = '', custB = '', boy1Token = '', boy1Id = '', boy2Id = '';
let areaId = '', homeCat = '', vendorId = '', vendor2Id = '';

const order = (time: string, v = vendorId) => ({
  category: 'home',
  selections: { cleaningType: 'standard', bedrooms: '1', bathrooms: '1', footage: 'standard', extras: [] as string[] },
  vendorId: v,
  scheduledAt: at(time),
  address: { line: '1 Main St', city: 'New York', state: 'NY', latitude: 40.7, longitude: -74 },
});
const place = async (time: string, token = custA, v = vendorId) => (await call('POST', '/bookings', order(time, v), token)).json().id as string;

describe('phase 3: customer actions, reviews, admin controls', () => {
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
    const mk = async (n: number) => {
      const v = await call('POST', '/admin/vendors', {
        ownerName: `Vee ${n}`, email: `v${n}-${stamp}@example.com`, phone: '5551234567', businessName: `Sparkle ${n}`, categoryIds: [homeCat], areaIds: [areaId], temporaryPassword: 'Temp1234ab',
      }, adminToken);
      const token = (await call('POST', '/auth/login', { email: `v${n}-${stamp}@example.com`, password: 'Temp1234ab' })).json().token;
      return { id: v.json().vendor.id as string, token: token as string };
    };
    const v1 = await mk(1);
    vendorId = v1.id;
    vendorToken = v1.token;
    const v2 = await mk(2);
    vendor2Id = v2.id;
    await call('POST', '/vendor/service-boys', { name: 'Other Boy', email: `ob-${stamp}@example.com`, phone: '5559990099' }, v2.token); // vendor 2 needs a service boy to take bookings

    for (const n of [1, 2]) {
      const boy = await call('POST', '/vendor/service-boys', { name: `Boy ${n}`, email: `boy${n}-${stamp}@example.com`, phone: `55599900${n}0` }, vendorToken);
      const login = await call('POST', '/auth/login', { email: `boy${n}-${stamp}@example.com`, password: boy.json().temporaryPassword });
      await call('PATCH', '/service-boy/status', { isOnline: true }, login.json().token);
      if (n === 1) { boy1Id = boy.json().id; boy1Token = login.json().token; } else boy2Id = boy.json().id;
    }
    custA = (await call('POST', '/auth/register', { email: `a${stamp}@example.com`, password, name: 'Cathy Customer', phone: '5550001111' })).json().token;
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

  it('customer cancels a pending booking; others cannot; assigned ones are refused', async () => {
    const id = await place('09:00');
    assert.equal((await call('PATCH', `/bookings/${id}/cancel`, { reason: 'Plans changed' }, custB)).statusCode, 404); // not theirs
    const done = await call('PATCH', `/bookings/${id}/cancel`, { reason: 'Plans changed' }, custA);
    assert.equal(done.statusCode, 200, done.body);
    assert.equal(done.json().status, 'cancelled');
    assert.equal(done.json().cancelReason, 'Plans changed');
    assert.equal(done.json().cancelledBy, 'user');
    assert.ok(done.json().cancelledAt);
    assert.equal((await call('PATCH', `/bookings/${id}/cancel`, {}, custA)).statusCode, 409);
    assert.equal((await call('GET', '/bookings?tab=previous', undefined, custA)).json()[0].status, 'cancelled');

    const assigned = await place('10:00');
    await call('PATCH', `/vendor/bookings/${assigned}/accept`, {}, vendorToken);
    assert.equal((await call('PATCH', `/bookings/${assigned}/cancel`, undefined, custA)).statusCode, 200); // confirmed can still be cancelled (no body needed)
    const b2 = await place('10:00');
    await call('PATCH', `/vendor/bookings/${b2}/accept`, {}, vendorToken);
    await call('PATCH', `/vendor/bookings/${b2}/assign`, { serviceBoyId: boy1Id }, vendorToken);
    assert.equal((await call('PATCH', `/bookings/${b2}/cancel`, {}, custA)).statusCode, 409); // service boy assigned
  });

  it('customer reschedules: slot rules apply and a confirmed booking returns to pending', async () => {
    const id = await place('11:00');
    await call('PATCH', `/vendor/bookings/${id}/accept`, {}, vendorToken);
    const moved = await call('PATCH', `/bookings/${id}/reschedule`, { scheduledAt: at('14:00') }, custA);
    assert.equal(moved.statusCode, 200, moved.body);
    assert.equal(moved.json().scheduledTime, '2:00 PM');
    assert.equal(moved.json().status, 'pending'); // the vendor accepts the new time
    assert.equal((await call('PATCH', `/bookings/${id}/reschedule`, { scheduledAt: at('13:00') }, custA)).statusCode, 400); // not a slot (lunch)
    assert.equal((await call('PATCH', `/bookings/${id}/reschedule`, { scheduledAt: '2020-01-01T09:00:00.000Z' }, custA)).statusCode, 400); // the past
    assert.equal((await call('PATCH', `/bookings/${id}/reschedule`, { scheduledAt: at('15:00') }, custB)).statusCode, 404);
    assert.equal((await call('PATCH', `/bookings/${id}/reschedule`, { scheduledAt: 'tomorrow' }, custA)).statusCode, 400);
  });

  it('review: only after completion, once; ratings reach the vendor, the service boy and the public lists', async () => {
    const id = await place('15:00');
    assert.equal((await call('POST', `/bookings/${id}/review`, { rating: 5 }, custA)).statusCode, 409); // not completed yet
    await call('PATCH', `/vendor/bookings/${id}/accept`, {}, vendorToken);
    await call('PATCH', `/vendor/bookings/${id}/assign`, { serviceBoyId: boy1Id }, vendorToken);
    await call('PATCH', `/service-boy/jobs/${id}/accept`, {}, boy1Token);
    for (const status of ['on_way', 'arrived', 'in_progress']) await call('PATCH', `/service-boy/jobs/${id}/status`, { status }, boy1Token);
    assert.equal((await call('PATCH', `/service-boy/jobs/${id}/complete`, {}, boy1Token)).json().status, 'completed');

    assert.equal((await call('POST', `/bookings/${id}/review`, { rating: 6 }, custA)).statusCode, 400);
    assert.equal((await call('POST', `/bookings/${id}/review`, { rating: 4 }, custB)).statusCode, 404);
    const r = await call('POST', `/bookings/${id}/review`, { rating: 4, comment: 'Very tidy' }, custA);
    assert.equal(r.statusCode, 201, r.body);
    assert.equal(r.json().rating, 4);
    assert.equal(r.json().review, 'Very tidy');
    assert.equal((await call('POST', `/bookings/${id}/review`, { rating: 5 }, custA)).statusCode, 409); // once

    const list = (await call('GET', `/vendors/${vendorId}/reviews`)).json();
    assert.equal(list.length, 1);
    assert.equal(list[0].customerName, 'Cathy C.'); // shortened for privacy
    assert.equal(list[0].rating, 4);
    const sum = (await call('GET', `/vendors/${vendorId}/reviews/summary`)).json();
    assert.deepEqual([sum.averageRating, sum.totalReviews, sum.ratingBreakdown['4']], [4, 1, 1]);
    assert.equal((await call('GET', '/vendor/reviews', undefined, vendorToken)).json().length, 1);
    assert.equal((await call('GET', '/service-boy/reviews', undefined, boy1Token)).json().length, 1);
    assert.equal((await call('GET', '/service-boy/stats', undefined, boy1Token)).json().averageRating, 4);
    assert.equal((await call('GET', `/vendors/${vendorId}`)).json().rating, 4);
    assert.equal((await call('GET', `/bookings/${id}`, undefined, custA)).json().rating, 4);
  });

  it('admin: dashboard figures, counts and settings', async () => {
    const s = (await call('GET', '/admin/dashboard/stats', undefined, adminToken)).json();
    assert.equal(s.totalVendors, 2);
    assert.equal(s.activeVendors, 2);
    assert.equal(s.totalCustomers, 2);
    assert.equal(s.completedBookings, 1);
    assert.equal(s.totalRevenue, 210.6);
    assert.equal(s.todayRevenue, 210.6);
    assert.equal(s.monthlyRevenue, 210.6);
    assert.ok(s.totalBookings >= 5);
    assert.equal(s.revenueGrowthWeek, null); // nothing in the week before to compare with
    assert.equal((await call('GET', '/admin/dashboard/stats', undefined, custA)).statusCode, 403);

    const counts = (await call('GET', '/admin/bookings/counts', undefined, adminToken)).json();
    assert.equal(counts.completed, 1);
    assert.equal(counts.all, s.totalBookings);

    const cfg = (await call('GET', '/admin/settings', undefined, adminToken)).json();
    assert.deepEqual([cfg.platformFee, cfg.taxRate, cfg.timezone], [5, 0.08, 'UTC']);
    assert.equal((await call('PUT', '/admin/settings', {}, adminToken)).statusCode, 400);
    assert.equal((await call('PUT', '/admin/settings', { timezone: 'Mars/Base' }, adminToken)).statusCode, 400);
    assert.equal((await call('PUT', '/admin/settings', { bookingSlots: ['9am'] }, adminToken)).statusCode, 400);
    const upd = await call('PUT', '/admin/settings', { platformFee: 6, supportEmail: 'help@vega.test' }, adminToken);
    assert.equal(upd.statusCode, 200, upd.body);
    assert.equal(upd.json().platformFee, 6);
    assert.equal(upd.json().supportEmail, 'help@vega.test');
    const q = (await call('POST', '/bookings/quote', { category: 'home', selections: order('09:00').selections }, custA)).json();
    assert.equal(q.quote.platformFee, 6); // new quotes use the new fee
    await call('PUT', '/admin/settings', { platformFee: 5 }, adminToken);
  });

  it('admin controls: cancel (reason), reassign, restart, complete', async () => {
    const id = await place('16:00');
    assert.equal((await call('PATCH', `/admin/bookings/${id}/cancel`, {}, adminToken)).statusCode, 400); // reason required
    await call('PATCH', `/vendor/bookings/${id}/accept`, {}, vendorToken);
    await call('PATCH', `/vendor/bookings/${id}/assign`, { serviceBoyId: boy1Id }, vendorToken);

    // another service boy of the same vendor
    const re = await call('PATCH', `/admin/bookings/${id}/reassign`, { serviceBoyId: boy2Id, notes: 'Boy 1 is sick' }, adminToken);
    assert.equal(re.statusCode, 200, re.body);
    assert.equal(re.json().serviceBoyName, 'Boy 2');
    assert.equal(re.json().status, 'assigned');
    assert.equal((await call('PATCH', `/admin/bookings/${id}/reassign`, {}, adminToken)).statusCode, 400);
    assert.equal((await call('PATCH', `/admin/bookings/${id}/reassign`, { serviceBoyId: '11111111-1111-4111-8111-111111111111' }, adminToken)).statusCode, 404);

    // another vendor takes over: back to pending, no service boy
    const moved = await call('PATCH', `/admin/bookings/${id}/reassign`, { vendorId: vendor2Id }, adminToken);
    assert.equal(moved.statusCode, 200, moved.body);
    assert.equal(moved.json().vendorName, 'Sparkle 2');
    assert.equal(moved.json().status, 'pending');
    assert.equal(moved.json().serviceBoyName, undefined);

    // restart only moves non-pending bookings
    assert.equal((await call('PATCH', `/admin/bookings/${id}/restart`, {}, adminToken)).statusCode, 409);
    await call('PATCH', `/admin/bookings/${id}/cancel`, { reason: 'Customer called' }, adminToken);
    const restarted = await call('PATCH', `/admin/bookings/${id}/restart`, { notes: 'Customer changed their mind' }, adminToken);
    assert.equal(restarted.statusCode, 200, restarted.body);
    assert.equal(restarted.json().status, 'pending');
    assert.equal(restarted.json().cancelReason, undefined);

    // complete
    await call('PATCH', `/vendor/bookings/${id}/accept`, {}, (await call('POST', '/auth/login', { email: `v2-${stamp}@example.com`, password: 'Temp1234ab' })).json().token);
    const done = await call('PATCH', `/admin/bookings/${id}/complete`, { notes: 'Confirmed by phone' }, adminToken);
    assert.equal(done.statusCode, 200, done.body);
    assert.equal(done.json().status, 'completed');
    assert.equal((await call('PATCH', `/admin/bookings/${id}/complete`, {}, adminToken)).statusCode, 409);
    assert.equal((await call('PATCH', `/admin/bookings/${id}/cancel`, { reason: 'x' }, adminToken)).statusCode, 409);
    assert.equal((await call('PATCH', `/admin/bookings/${id}/cancel`, { reason: 'x' }, custA)).statusCode, 403);
  });

  it('vendor: edit and delete a live service, service-boy location, bulk pricing', async () => {
    const req = await call('POST', '/vendor/service-requests', {
      categoryId: homeCat, serviceName: 'Carpet Cleaning', description: 'Steam cleaning', price: 100, duration: 120, areaIds: [areaId],
    }, vendorToken);
    const approved = await call('PATCH', `/admin/service-requests/${req.json().id}/approve`, {}, adminToken);
    const serviceId = approved.json().serviceId;
    assert.ok(serviceId);

    const edit = await call('PUT', `/vendor/services/${serviceId}`, { price: 120, name: 'Carpet Deep Clean', duration: 90 }, vendorToken);
    assert.equal(edit.statusCode, 200, edit.body);
    assert.deepEqual([edit.json().price, edit.json().basePrice, edit.json().name, edit.json().duration], [120, 120, 'Carpet Deep Clean', 90]);
    assert.equal((await call('PUT', `/vendor/services/${serviceId}`, { areaIds: ['11111111-1111-4111-8111-111111111111'] }, vendorToken)).statusCode, 400);
    assert.equal((await call('PUT', `/vendor/services/${serviceId}`, { price: -5 }, vendorToken)).statusCode, 400);
    assert.equal((await call('PUT', `/vendor/services/${serviceId}`, { price: 5 }, adminToken)).statusCode, 403);
    assert.equal((await call('DELETE', `/vendor/services/${serviceId}`, undefined, vendorToken)).statusCode, 200);
    assert.equal((await call('DELETE', `/vendor/services/${serviceId}`, undefined, vendorToken)).statusCode, 404);

    // Track button: nothing until the service boy sends a location
    const empty = (await call('GET', `/vendor/service-boys/${boy1Id}/location`, undefined, vendorToken)).json();
    assert.equal(empty.latitude, null);
    await call('POST', '/service-boy/location', { latitude: 40.75, longitude: -73.99 }, boy1Token);
    const loc = (await call('GET', `/vendor/service-boys/${boy1Id}/location`, undefined, vendorToken)).json();
    assert.deepEqual([loc.latitude, loc.longitude], [40.75, -73.99]);
    assert.ok(loc.updatedAt);
    assert.equal((await call('GET', `/vendor/service-boys/${boy1Id}/location`, undefined, (await call('POST', '/auth/login', { email: `v2-${stamp}@example.com`, password: 'Temp1234ab' })).json().token)).statusCode, 404); // not their service boy

    // several prices at once
    const bulk = await call('PUT', '/vendor/pricing/home', { overrides: [{ field: 'extras', key: 'oven', value: 25 }, { field: 'cleaningType', key: 'deep', enabled: false }, { field: 'base', value: 200 }] }, vendorToken);
    assert.equal(bulk.statusCode, 200, bulk.body);
    const opt = (res: any, field: string, key: string) => res.fields.find((f: any) => f.field === field).options.find((o: any) => o.key === key);
    assert.equal(opt(bulk.json(), 'extras', 'oven').value, 25);
    assert.equal(opt(bulk.json(), 'extras', 'oven').customized, true);
    assert.equal(opt(bulk.json(), 'cleaningType', 'deep').enabled, false);
    assert.equal(bulk.json().serviceBase, 200);
    assert.equal((await call('PUT', '/vendor/pricing/home', { overrides: [{ field: 'nope', key: 'x', value: 1 }] }, vendorToken)).statusCode, 400);
    assert.equal((await call('PUT', '/vendor/pricing/home', { overrides: [] }, vendorToken)).statusCode, 400);
  });

  it('public vendor detail: phone, categories, areas, services', async () => {
    const v = (await call('GET', `/vendors/${vendorId}`)).json();
    assert.equal(v.businessName, 'Sparkle 1');
    assert.equal(v.phone, '5551234567');
    assert.equal(v.categories[0].name, 'Home Cleaning');
    assert.equal(v.serviceAreas[0].city, 'New York');
    assert.ok(Array.isArray(v.services));
    assert.equal(v.isStoreOpen, true);
    assert.equal((await call('GET', '/vendors/11111111-1111-4111-8111-111111111111')).statusCode, 404);
    assert.equal((await call('GET', '/vendors/not-a-uuid')).statusCode, 400);
  });
});
