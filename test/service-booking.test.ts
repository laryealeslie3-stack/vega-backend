// End to end: a vendor lists a service, an admin approves it, a customer finds it, books it at its own price,
// the vendor and service boy do the job and the customer rates it.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import EmbeddedPostgres from 'embedded-postgres';
import type { FastifyInstance } from 'fastify';
import { applySql } from '../scripts/apply-sql';
import { stopPostgres } from '../scripts/stop-postgres';

const port = 8200 + Math.floor(Math.random() * 300);
const dataDir = mkdtempSync(path.join(tmpdir(), 'vega-pg9-'));
const pg = new EmbeddedPostgres({ databaseDir: dataDir, user: 'postgres', password: 'postgres', port, persistent: false });

let app: FastifyInstance;
let pool: typeof import('../src/db/pg').pool;
type M = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
const call = (method: M, url: string, payload?: unknown, token?: string) =>
  app.inject({ method, url: `/api/v1${url}`, payload: payload as object, headers: token ? { authorization: `Bearer ${token}` } : undefined });

const stamp = Date.now();
const password = 'Password123!';
let admin = '', v1 = '', v2 = '', cust = '', boy = '', boyId = '', vendorId = '', vendor2Id = '', area = '', otherArea = '';
const cats: Record<string, string> = {};
const ids: Record<string, string> = {};
const homeSel = { cleaningType: 'standard', bedrooms: '1', bathrooms: '1', footage: 'standard', extras: [] as string[] };
const carSel = { carType: 'compact', serviceType: 'exterior', extras: [] as string[] };

async function addService(token: string, body: Record<string, unknown>) {
  const created = await call('POST', '/vendor/service-requests', { description: 'As described', duration: 90, areaIds: [area], ...body }, token);
  assert.equal(created.statusCode, 201, created.body);
  const ok = await call('PATCH', `/admin/service-requests/${created.json().id}/approve`, {}, admin);
  assert.equal(ok.statusCode, 200, ok.body);
  return ok.json().serviceId as string;
}
const option = (p: any, field: string, key: string) => p.fields.find((f: any) => f.field === field).options.find((o: any) => o.key === key);
const quote = (category: string, selections: unknown, serviceId?: string, areaId?: string) => call('POST', '/bookings/quote', { category, selections, serviceId, areaId });

async function freeSlot(id: string) {
  for (let d = 1; d <= 7; d += 1) {
    const day = new Date(Date.now() + d * 86400000).toISOString().slice(0, 10);
    const slot = (await call('GET', `/vendors/${id}/availability?date=${day}`)).json().find((s: any) => s.available);
    if (slot) return slot.startsAt as string;
  }
  throw new Error('no slot');
}

describe('booking a vendor service', () => {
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
    const login = async (email: string, pw: string) => (await call('POST', '/auth/login', { email, password: pw })).json().token as string;
    admin = await login(`admin${stamp}@example.com`, password);
    // a category with a slug but no booking flow
    await pool.query("INSERT INTO vega.categories (name, slug, sort_order) VALUES ('Car Washing', 'car-washing', 9)");
    const list = await call('GET', '/categories');
    assert.equal(list.statusCode, 200, list.body);
    for (const c of list.json()) cats[c.name] = c.id;
    assert.equal(list.json().find((c: any) => c.name === 'Car Washing').key, null);
    area = (await call('POST', '/admin/areas', { name: 'Manhattan', city: 'New York', state: 'NY' }, admin)).json().id;
    otherArea = (await call('POST', '/admin/areas', { name: 'Elsewhere', city: 'Boston', state: 'MA' }, admin)).json().id;
    for (const n of [1, 2]) {
      const v = await call('POST', '/admin/vendors', {
        ownerName: 'Vee', email: `v${n}-${stamp}@example.com`, phone: '5551234567', businessName: `Sparkle ${n}`,
        categoryIds: [cats['Home Cleaning']], areaIds: [area, otherArea], temporaryPassword: 'Temp1234ab',
      }, admin);
      const token = await login(`v${n}-${stamp}@example.com`, 'Temp1234ab');
      const b = await call('POST', '/vendor/service-boys', { name: `Boy ${n}`, email: `boy${n}-${stamp}@example.com`, phone: `55599900${n}0` }, token);
      if (n === 1) {
        v1 = token; vendorId = v.json().vendor.id; boyId = b.json().id;
        boy = await login(`boy1-${stamp}@example.com`, b.json().temporaryPassword);
        await call('PATCH', '/service-boy/status', { isOnline: true }, boy);
      } else { v2 = token; vendor2Id = v.json().vendor.id; }
    }
    cust = (await call('POST', '/auth/register', { email: `c${stamp}@example.com`, password, name: 'Cathy Customer', phone: '5550001111' })).json().token;
  });
  after(async () => {
    await app?.close();
    await pool?.end();
    await stopPostgres(pg, dataDir);
    setTimeout(() => process.exit(process.exitCode ?? 0), 1500).unref();
  });

  it("vendor option prices are checked, stored and used", async () => {
    const req = { categoryId: cats['Home Cleaning'], serviceName: 'Family Home Clean', description: 'd', price: 120, duration: 90, areaIds: [area] };
    const bad = (o: unknown) => call('POST', '/vendor/service-requests', { ...req, pricingOverrides: o }, v1);
    assert.equal((await bad([{ field: 'cleaningType', key: 'nope', price: 1 }])).statusCode, 400);
    assert.equal((await bad([{ field: 'cleaningType', key: 'deep', price: 0 }])).statusCode, 400);
    assert.equal((await bad(['standard', 'deep', 'moveinout'].map((key) => ({ field: 'cleaningType', key, enabled: false })))).statusCode, 400);

    ids.home = await addService(v1, {
      categoryId: cats['Home Cleaning'], serviceName: 'Family Home Clean', price: 120,
      pricingOverrides: [{ field: 'cleaningType', key: 'deep', price: 1.5 }, { field: 'extras', key: 'oven', price: 0, enabled: true }, { field: 'cleaningType', key: 'moveinout', enabled: false }],
    });
    const p = (await call('GET', `/services/${ids.home}/pricing`)).json();
    assert.equal(p.serviceBase, 120);
    assert.equal(option(p, 'cleaningType', 'deep').value, 1.5);
    assert.equal(option(p, 'extras', 'oven').value, 0);
    assert.equal(option(p, 'extras', 'laundry'), undefined); // never switched on: not offered
    assert.equal(option(p, 'cleaningType', 'moveinout'), undefined);
    // the platform prices and the vendor's category prices are untouched
    assert.equal(option((await call('GET', '/pricing/home')).json(), 'cleaningType', 'deep').value, 1.75);
    assert.equal(option((await call('GET', '/vendor/pricing/home', undefined, v1)).json(), 'cleaningType', 'deep').value, 1.75);
  });

  it('car and office: the service price is the cheapest option, the others keep their difference', async () => {
    // neither category was in the vendor's sign-up
    ids.car = await addService(v1, { categoryId: cats['Car Cleaning'], serviceName: 'Mobile Car Care', price: 50 });
    ids.office = await addService(v1, { categoryId: cats['Office Cleaning'], serviceName: 'Office Shine', price: 100 });
    const car = (await call('GET', `/services/${ids.car}/pricing`)).json();
    assert.equal(option(car, 'serviceType', 'exterior').value, 50);
    assert.equal(option(car, 'serviceType', 'interior').value, 70); // 55 - 35 + 50
    const q = (await quote('car', { ...carSel, serviceType: 'interior' }, ids.car)).json();
    assert.equal(q.quote.servicePrice, 70);
    assert.equal(q.quote.serviceName, 'Mobile Car Care');
    assert.equal(q.quote.serviceDetails, 'Interior Cleaning, Small / Compact');
    const o = (await quote('office', { size: 'small', serviceType: 'standard', restrooms: 4, extras: [] }, ids.office)).json();
    assert.equal(o.quote.servicePrice, 150); // 100 + 2 x 25
    const officeFields = (await call('GET', `/services/${ids.office}/pricing`)).json().fields;
    assert.equal(officeFields.find((f: any) => f.field === 'restrooms').includedCount, 2);
    const steps = (await call('GET', '/pricing/office/flow')).json().steps;
    assert.deepEqual(steps[0].fields, ['size', 'restrooms']);
  });

  it('catalogue: real vendor services with their starting price, by area', async () => {
    const live = (await call('GET', `/services?areaId=${area}`)).json();
    assert.equal(live.length, 3);
    const home = live.find((s: any) => s.id === ids.home);
    assert.deepEqual([home.name, home.vendorName, home.startingPrice, home.categoryKey, home.vendorIsOpen], ['Family Home Clean', 'Sparkle 1', 120, 'home', true]);
    assert.equal(home.pricingOverrides, undefined);
    assert.equal((await call('GET', `/services?areaId=${otherArea}`)).json().length, 0);
    assert.equal((await call('GET', `/services/${ids.home}`)).json().duration, 90);
  });

  it('quote: only the vendor of the service, only where it is offered', async () => {
    const q = (await quote('home', { ...homeSel, cleaningType: 'deep' }, ids.home, area)).json();
    assert.equal(q.quote.servicePrice, 180);
    assert.deepEqual(q.vendors.map((v: any) => v.id), [vendorId]);
    assert.equal(q.vendors[0].quote.total, q.quote.total);
    assert.equal((await quote('home', homeSel, ids.home, otherArea)).json().vendors.length, 0);
    assert.equal((await quote('home', { ...homeSel, cleaningType: 'moveinout' }, ids.home)).statusCode, 409);
    assert.equal((await quote('car', carSel, ids.home)).statusCode, 400);
    assert.equal((await quote('home', homeSel, area)).statusCode, 404);
    // without a service the flow still compares every vendor at the category prices
    const all = (await quote('home', homeSel, undefined, area)).json();
    assert.equal(all.vendors.length, 2);
    assert.equal(all.quote.servicePrice, 190);
    await call('PATCH', '/vendor/store-status', { isOpen: false }, v1);
    assert.equal((await quote('home', homeSel, ids.home, area)).json().vendors.length, 0);
    await call('PATCH', '/vendor/store-status', { isOpen: true }, v1);
  });

  it('a category without a booking flow sells its services at a fixed price', async () => {
    ids.wash = await addService(v2, { categoryId: cats['Car Washing'], serviceName: 'Quick Wash', price: 25 });
    const s = (await call('GET', `/services/${ids.wash}`)).json();
    assert.deepEqual([s.categoryKey, s.startingPrice], [null, 25]);
    assert.equal((await call('GET', `/services/${ids.wash}/pricing`)).statusCode, 404);
    const q = await quote('service', {}, ids.wash, area);
    assert.equal(q.statusCode, 200, q.body);
    assert.equal(q.json().quote.total, 27); // 25 + tax 2
    assert.equal(q.json().vendors[0].id, vendor2Id);
    assert.equal((await quote('service', {})).statusCode, 400);
    const placed = await call('POST', '/bookings', {
      category: 'service', serviceId: ids.wash, vendorId: vendor2Id, scheduledAt: await freeSlot(vendor2Id), address: { line: '1 Main St' },
    }, cust);
    assert.equal(placed.statusCode, 201, placed.body);
    assert.equal(placed.json().serviceName, 'Quick Wash');
    assert.equal(placed.json().amount, 27);
    const bad = [{ field: 'extras', key: 'oven', price: 1 }];
    assert.equal((await call('POST', '/vendor/service-requests', { categoryId: cats['Car Washing'], serviceName: 'x', description: 'd', price: 5, duration: 5, areaIds: [area], pricingOverrides: bad }, v2)).statusCode, 400);
  });

  it('books the service, does the job and the service gets its rating', async () => {
    const body = {
      category: 'home', serviceId: ids.home, vendorId, selections: { ...homeSel, cleaningType: 'deep', extras: ['oven'] },
      scheduledAt: await freeSlot(vendorId), address: { line: '1 Main St', city: 'New York' },
    };
    assert.equal((await call('POST', '/bookings', { ...body, vendorId: vendor2Id }, cust)).statusCode, 400);
    const placed = await call('POST', '/bookings', body, cust);
    assert.equal(placed.statusCode, 201, placed.body);
    const b = placed.json();
    assert.equal(b.serviceId, ids.home);
    assert.equal(b.serviceName, 'Family Home Clean');
    assert.match(b.serviceDetails, /^Deep Cleaning, /);
    assert.equal(b.priceBreakdown.servicePrice, 180);

    const step = async (method: M, url: string, payload: unknown, token: string) => {
      const r = await call(method, url, payload, token);
      assert.ok(r.statusCode < 300, `${url}: ${r.body}`);
      return r.json();
    };
    await step('PATCH', `/vendor/bookings/${b.id}/accept`, {}, v1);
    await step('PATCH', `/vendor/bookings/${b.id}/assign`, { serviceBoyId: boyId }, v1);
    await step('PATCH', `/service-boy/jobs/${b.id}/accept`, {}, boy);
    for (const status of ['on_way', 'arrived', 'in_progress']) await step('PATCH', `/service-boy/jobs/${b.id}/status`, { status }, boy);
    await step('PATCH', `/service-boy/jobs/${b.id}/complete`, {}, boy);
    await step('POST', `/bookings/${b.id}/review`, { rating: 4, comment: 'Good' }, cust);
    const s = (await call('GET', `/services/${ids.home}`)).json();
    assert.deepEqual([s.rating, s.totalReviews, s.totalBookings], [4, 1, 1]);
  });

  it('vendor changes the prices of one service', async () => {
    const url = `/vendor/services/${ids.home}/pricing`;
    const before = (await call('GET', url, undefined, v1)).json();
    assert.deepEqual([option(before, 'cleaningType', 'deep').value, option(before, 'cleaningType', 'deep').platformValue], [1.5, 1.75]);
    assert.equal(option(before, 'cleaningType', 'moveinout').enabled, false);
    const saved = await call('PUT', url, { price: 130, overrides: [{ field: 'cleaningType', key: 'deep' }, { field: 'cleaningType', key: 'moveinout', enabled: true }] }, v1);
    assert.equal(saved.statusCode, 200, saved.body);
    assert.deepEqual([saved.json().serviceBase, option(saved.json(), 'cleaningType', 'deep').value], [130, 1.75]);
    assert.equal(option(saved.json(), 'extras', 'oven').value, 0); // not sent: kept
    const { startingPrice, vendorId } = (await call('GET', `/services/${ids.home}`)).json();
    assert.equal(startingPrice, 130);
    // The page of the vendor shows the same price
    const { services } = (await call('GET', `/vendors/${vendorId}`)).json();
    assert.equal(services.find((s: any) => s.id === ids.home).startingPrice, 130);
    // "Lowest price" goes by the price customers see
    const cheapest = (await call('GET', '/services?sort=price_asc&limit=100')).json().map((s: any) => s.startingPrice);
    assert.deepEqual(cheapest, [...cheapest].sort((a: number, b: number) => a - b));
    const firstTwo = (await call('GET', '/services?sort=price_desc&limit=2')).json().map((s: any) => s.startingPrice);
    assert.deepEqual(firstTwo, [...cheapest].reverse().slice(0, 2));
    assert.equal((await call('GET', url, undefined, v2)).statusCode, 404);
    assert.equal((await call('PUT', url, { price: 1 }, v2)).statusCode, 404);
    assert.equal((await call('GET', `/vendor/services/${ids.wash}/pricing`, undefined, v2)).statusCode, 409);
  });

  it('prices with cents stay exact and the lines of a quote add up to the total', async () => {
    const check = (q: any, servicePrice: number) => {
      assert.equal(q.servicePrice, servicePrice);
      assert.equal(Math.round(q.lines.reduce((sum: number, l: any) => sum + l.amount, 0) * 100) / 100, q.total);
    };
    const home = await addService(v1, {
      categoryId: cats['Home Cleaning'], serviceName: 'Window Shine', price: 149.5,
      pricingOverrides: [{ field: 'extras', key: 'oven', price: 12.35, enabled: true }],
    });
    // The card in the app, the page of the service and the booking show the price the vendor typed
    assert.equal((await call('GET', `/services/${home}`)).json().startingPrice, 149.5);
    check((await quote('home', homeSel, home)).json().quote, 149.5);
    const selections = { ...homeSel, cleaningType: 'deep', extras: ['oven'] };
    const deep = (await quote('home', selections, home, area)).json();
    check(deep.quote, 273.98); // 149.50 x 1.75 = 261.63, + 12.35
    assert.equal(deep.quote.total, 295.9); // + 21.92 tax
    assert.equal(deep.vendors[0].quote.total, 295.9);
    const placed = await call('POST', '/bookings', { category: 'home', serviceId: home, vendorId, selections, scheduledAt: await freeSlot(vendorId), address: { line: '1 Main St' } }, cust);
    assert.equal(placed.statusCode, 201, placed.body);
    assert.deepEqual([placed.json().priceBreakdown.servicePrice, placed.json().amount], [273.98, 295.9]);

    const car = await addService(v1, { categoryId: cats['Car Cleaning'], serviceName: 'Shiny Car', price: 45.5 });
    const large = (await quote('car', { ...carSel, carType: 'large' }, car)).json().quote;
    check(large, 68.25);
    assert.deepEqual(large.lines.slice(0, 2).map((l: any) => l.amount), [45.5, 22.75]);

    const office = await addService(v1, { categoryId: cats['Office Cleaning'], serviceName: 'Tidy Office', price: 99.9 });
    check((await quote('office', { size: 'small', serviceType: 'deep', restrooms: 4, extras: [] }, office)).json().quote, 224.85); // (99.90 + 2 x 25) x 1.5
  });

  it('a service that is switched off can no longer be booked', async () => {
    const slot = await freeSlot(vendorId);
    await call('PATCH', `/vendor/services/${ids.car}/toggle`, {}, v1);
    assert.equal((await quote('car', carSel, ids.car)).statusCode, 404);
    assert.equal((await call('POST', '/bookings', { category: 'car', serviceId: ids.car, vendorId, selections: carSel, scheduledAt: slot, address: { line: 'x' } }, cust)).statusCode, 404);
  });

  it('flow steps can be reordered and deleted', async () => {
    const steps = async () => (await call('GET', '/admin/flow-steps/home', undefined, admin)).json().steps;
    const first = await steps();
    const reversed = [...first].reverse().map((s: any) => s.id);
    const re = await call('PUT', '/admin/flow-steps/home/reorder', { stepIds: reversed }, admin);
    assert.equal(re.statusCode, 200, re.body);
    assert.deepEqual((await steps()).map((s: any) => s.id), reversed);
    assert.equal((await call('PUT', '/admin/flow-steps/home/reorder', { stepIds: reversed.slice(1) }, admin)).statusCode, 400);
    assert.equal((await call('DELETE', `/admin/flow-steps/${reversed[0]}`, undefined, admin)).statusCode, 204);
    assert.deepEqual((await steps()).map((s: any) => s.stepOrder), [1, 2]);
  });
});
