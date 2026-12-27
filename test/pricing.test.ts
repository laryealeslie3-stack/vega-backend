// Option text (description / included / duration / example car models) and per-vendor overrides.
// Admin sets the platform defaults; each vendor may override price/text/availability for its own store.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import EmbeddedPostgres from 'embedded-postgres';
import type { FastifyInstance } from 'fastify';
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

let adminToken = '', cust = '', v1 = '', v2 = '', v1Id = '', v2Id = '';
const home = { category: 'home', selections: { cleaningType: 'standard', bedrooms: '1', bathrooms: '1', footage: 'standard', extras: [] as string[] } };
const optionOf = (pricing: any, field: string, key: string) => pricing.fields.find((f: any) => f.field === field).options.find((o: any) => o.key === key);

describe('option text and vendor overrides', () => {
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

    const cats = (await call('GET', '/categories')).json();
    const homeCat = cats.find((c: any) => c.name === 'Home Cleaning').id;
    const carCat = cats.find((c: any) => c.name === 'Car Cleaning').id;
    const area = (await call('POST', '/admin/areas', { name: 'Manhattan', city: 'New York', state: 'NY' }, adminToken)).json().id;
    // vendor 1 offers Home + Car, vendor 2 only Home; each has one service boy (required to be offered to customers)
    const make = async (n: number, categoryIds: string[]) => {
      const r = await call('POST', '/admin/vendors', {
        ownerName: `Vendor ${n}`, email: `v${n}-${stamp}@example.com`, phone: '5551234567', businessName: `Store ${n}`, categoryIds, areaIds: [area], temporaryPassword: 'Temp1234ab',
      }, adminToken);
      const token = (await call('POST', '/auth/login', { email: `v${n}-${stamp}@example.com`, password: 'Temp1234ab' })).json().token;
      await call('POST', '/vendor/service-boys', { name: `Boy ${n}`, email: `boy${n}-${stamp}@example.com`, phone: `555000${n}000` }, token);
      return { token, id: r.json().vendor.id };
    };
    const a = await make(1, [homeCat, carCat]);
    const b = await make(2, [homeCat]);
    v1 = a.token; v1Id = a.id; v2 = b.token; v2Id = b.id;
    cust = (await call('POST', '/auth/register', { email: `c${stamp}@example.com`, password, name: 'Customer' })).json().token;
  });
  after(async () => {
    await app?.close();
    await pool?.end();
    await Promise.race([pg.stop().catch(() => undefined), new Promise((resolve) => setTimeout(resolve, 20000))]); // never let a slow shutdown hang the suite
    try {
      rmSync(dataDir, { recursive: true, force: true, maxRetries: 3 });
    } catch {
      /* temp folder is cleaned by the OS later */
    }
    // a slow Postgres shutdown must not keep the test process alive
    setTimeout(() => process.exit(process.exitCode ?? 0), 1500).unref();
  });

  it('the platform serves the screen text: descriptions, included lists, durations, example car models', async () => {
    const homeP = (await call('GET', '/pricing/home')).json();
    const types = homeP.fields.find((f: any) => f.field === 'cleaningType').options;
    assert.deepEqual(types.map((o: any) => o.key), ['standard', 'deep', 'moveinout']); // the order the screen shows them
    const deep = optionOf(homeP, 'cleaningType', 'deep');
    assert.equal(deep.description, 'Thorough top-to-bottom cleaning for a spotless home.');
    assert.equal(deep.included[0], 'Everything in Standard');
    assert.equal(deep.included.length, 6);
    assert.equal(optionOf(homeP, 'cleaningType', 'standard').included.includes('Vacuuming & mopping floors'), true);
    assert.equal(optionOf(homeP, 'extras', 'oven').description, 'Deep cleaning inside your oven, removing grease and buildup');

    const car = (await call('GET', '/pricing/car')).json();
    assert.equal(optionOf(car, 'carType', 'sedan').examples, 'Honda Accord, Toyota Camry, BMW 3 Series, Mercedes C-Class'); // the "model names"
    assert.equal(optionOf(car, 'carType', 'suv').examples, 'Honda CR-V, Toyota RAV4, Ford Explorer, Jeep Cherokee');
    assert.equal(optionOf(car, 'serviceType', 'full').durationLabel, '1-1.5 hours');
    assert.equal(optionOf(car, 'serviceType', 'exterior').included.length, 5);
    assert.equal(optionOf(car, 'carType', 'large').examples, 'Chevy Suburban, Ford F-150, Toyota Sienna, GMC Yukon');
    assert.deepEqual(car.fields.find((f: any) => f.field === 'carType').options.map((o: any) => o.key), ['compact', 'sedan', 'suv', 'large']);
    assert.deepEqual(car.fields.find((f: any) => f.field === 'serviceType').options.map((o: any) => [o.key, o.value]), [['exterior', 35], ['interior', 55], ['full', 79], ['detailing', 149]]);
    assert.deepEqual(car.fields.find((f: any) => f.field === 'extras').options.map((o: any) => o.key), ['leather', 'odor', 'headlight', 'petHair', 'wax', 'engine']);

    const office = (await call('GET', '/pricing/office')).json();
    assert.equal(optionOf(office, 'serviceType', 'deep').durationLabel, '4-6 hours');
    assert.equal(optionOf(office, 'size', 'small').description, 'Home offices, startups, small teams (5-10 people)');
    assert.equal(optionOf(office, 'size', 'small').examples, 'Up to 2,000 sq ft');
    assert.deepEqual(office.fields.find((f: any) => f.field === 'serviceType').options.map((o: any) => o.key), ['standard', 'deep', 'disinfection', 'moveinout']);
    assert.equal(office.fields.find((f: any) => f.field === 'extras').options.length, 8);
    const restrooms = office.fields.find((f: any) => f.field === 'restrooms');
    assert.equal(restrooms.includedCount, 2);
    assert.equal(restrooms.extraPrice, 25);
  });

  it('prices follow the booking screens: car = fixed service price x car type; office = (size + restrooms) x service', async () => {
    const quote = async (body: object) => (await call('POST', '/bookings/quote', body, cust)).json();
    // car: Exterior $35 x compact 1 = 35; $5 fee; 8% tax = 43.2 -> 43
    let r = await quote({ category: 'car', selections: { carType: 'compact', serviceType: 'exterior' } });
    assert.equal(r.quote.servicePrice, 35);
    assert.equal(r.quote.total, 43.2);
    // car: Full Detailing $149 x large 1.5 = 223.5 -> 224, + wax 60 + leather 50 = 334; +5 = 339; tax 27.12 -> 366
    r = await quote({ category: 'car', selections: { carType: 'large', serviceType: 'detailing', extras: ['wax', 'leather'] } });
    assert.equal(r.quote.servicePrice, 334);
    assert.equal(r.quote.total, 366.12);
    // office: medium 299 + 3 extra restrooms (5 total) x 25 = 374; x Deep 1.5 = 561; + carpet 150 = 711; +5 = 716; tax 57.28 -> 773
    r = await quote({ category: 'office', selections: { size: 'medium', serviceType: 'deep', restrooms: 5, extras: ['carpet'] } });
    assert.equal(r.quote.servicePrice, 711);
    assert.equal(r.quote.total, 773.28);
    // the first two restrooms are included; the number is optional
    r = await quote({ category: 'office', selections: { size: 'small', serviceType: 'standard', restrooms: 2 } });
    assert.equal(r.quote.servicePrice, 149);
    r = await quote({ category: 'office', selections: { size: 'small', serviceType: 'moveinout' } });
    assert.equal(r.quote.servicePrice, 298); // 149 x 2
    // quotes and unknown options
    assert.equal((await quote({ category: 'office', selections: { size: 'enterprise', serviceType: 'standard' } })).code, 'QUOTE_REQUIRED');
    assert.equal((await quote({ category: 'home', selections: { cleaningType: 'standard', bedrooms: 1, bathrooms: 1, footage: 'custom' } })).code, 'QUOTE_REQUIRED');
    assert.equal((await quote({ category: 'car', selections: { carType: 'luxury', serviceType: 'exterior' } })).code, 'INVALID_OPTION'); // switched off
    // numbers are accepted for bedroom / bathroom counts
    r = await quote({ category: 'home', selections: { cleaningType: 'standard', bedrooms: 2, bathrooms: 1, footage: 'standard' } });
    assert.equal(r.quote.servicePrice, 210);
  });

  it('with no overrides every vendor shows the platform price', async () => {
    const q = (await call('POST', '/bookings/quote', home, cust)).json();
    assert.equal(q.quote.total, 210.6);
    assert.deepEqual(q.vendors.map((v: any) => v.quote.total), [210.6, 210.6]);
  });

  it('a vendor sets its own price: its quote changes, the others and the platform reference do not', async () => {
    const put = await call('PUT', '/vendor/pricing/home/base', { price: 150 }, v1);
    assert.equal(put.statusCode, 200, put.body);
    assert.equal(put.json().serviceBase, 150);
    const q = (await call('POST', '/bookings/quote', home, cust)).json();
    assert.equal(q.quote.total, 210.6); // platform reference
    assert.deepEqual(q.vendors.map((v: any) => [v.businessName, v.quote.total]), [['Store 1', 167.4], ['Store 2', 210.6]]); // cheapest first
    // 150 + $5 fee = 155; tax 12.40; total 167.40 -> 167
    assert.equal(q.vendors[0].quote.servicePrice, 150);
    // the other vendor still sees the platform base
    assert.equal((await call('GET', '/vendor/pricing/home', undefined, v2)).json().serviceBase, 190);
  });

  it('a vendor sets its own description / included list / duration; customers see them on that vendor', async () => {
    const put = await call('PUT', '/vendor/pricing/home/cleaning_type.deep', { description: 'Our signature deep clean', included: ['Eco products', 'Steam cleaning'], durationLabel: '3-4 hours' }, v1);
    assert.equal(put.statusCode, 200, put.body);
    const mine = optionOf(put.json(), 'cleaningType', 'deep');
    assert.equal(mine.description, 'Our signature deep clean');
    assert.deepEqual(mine.included, ['Eco products', 'Steam cleaning']);
    assert.equal(mine.customized, true);
    assert.equal(mine.platformValue, 1.75);

    const seen = (await call('GET', `/vendors/${v1Id}/pricing/home`)).json();
    assert.equal(optionOf(seen, 'cleaningType', 'deep').description, 'Our signature deep clean');
    const other = (await call('GET', `/vendors/${v2Id}/pricing/home`)).json();
    assert.equal(optionOf(other, 'cleaningType', 'deep').description, 'Thorough top-to-bottom cleaning for a spotless home.'); // platform text
    assert.equal(optionOf(other, 'cleaningType', 'deep').customized, false);
    // the platform text itself is untouched
    assert.equal(optionOf((await call('GET', '/pricing/home')).json(), 'cleaningType', 'deep').description, 'Thorough top-to-bottom cleaning for a spotless home.');
  });

  it('a vendor can switch an option off: it is not offered for quotes that include it', async () => {
    assert.equal((await call('PUT', '/vendor/pricing/home/bedrooms.5+', { enabled: false }, v2)).statusCode, 200);
    const big = { category: 'home', selections: { ...home.selections, bedrooms: '5+' } };
    const q = (await call('POST', '/bookings/quote', big, cust)).json();
    assert.deepEqual(q.vendors.map((v: any) => v.businessName), ['Store 1']);
    const refused = await call('POST', '/bookings', { ...big, vendorId: v2Id, scheduledAt: `${day}T10:00:00.000Z`, address: { line: '1 Main St' } }, cust);
    assert.equal(refused.statusCode, 409);
    assert.equal(refused.json().code, 'OPTION_UNAVAILABLE');
    assert.equal((await call('PUT', '/vendor/pricing/home/base', { enabled: false }, v2)).statusCode, 400); // the base cannot be switched off
  });

  it('a booking is priced with the chosen vendor\'s own prices', async () => {
    const r = await call('POST', '/bookings', { ...home, vendorId: v1Id, scheduledAt: `${day}T10:00:00.000Z`, address: { line: '1 Main St' } }, cust);
    assert.equal(r.statusCode, 201, r.body);
    assert.equal(r.json().amount, 167.4);
    assert.deepEqual(r.json().priceBreakdown, { servicePrice: 150, discount: 0, platformFee: 5, tax: 12.4, total: 167.4 });
    const other = await call('POST', '/bookings', { ...home, vendorId: v2Id, scheduledAt: `${day}T10:00:00.000Z`, address: { line: '1 Main St' } }, cust);
    assert.equal(other.json().amount, 210.6);
  });

  it('reset goes back to the platform default', async () => {
    assert.equal((await call('DELETE', '/vendor/pricing/home/base', undefined, v1)).statusCode, 200);
    assert.equal((await call('GET', '/vendor/pricing/home', undefined, v1)).json().serviceBase, 190);
    // an override with nothing set is removed
    await call('PUT', '/vendor/pricing/home/extra.oven', { price: 10 }, v1);
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM vendor_pricing_overrides WHERE vendor_id = $1 AND rule_key = $2', [v1Id, 'extra.oven'])).rows[0].n, 1);
    await call('PUT', '/vendor/pricing/home/extra.oven', {}, v1);
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM vendor_pricing_overrides WHERE vendor_id = $1 AND rule_key = $2', [v1Id, 'extra.oven'])).rows[0].n, 0);
  });

  it('vendor override rules', async () => {
    assert.equal((await call('PUT', '/vendor/pricing/home/extra.piano', { price: 5 }, v1)).statusCode, 404);
    assert.equal((await call('PUT', '/vendor/pricing/home/extra.oven', { price: -1 }, v1)).statusCode, 400);
    assert.equal((await call('PUT', '/vendor/pricing/car/car_type.suv', { price: 30 }, v2)).statusCode, 403); // vendor 2 does not offer Car Cleaning
    assert.equal((await call('PUT', '/vendor/pricing/garden/base', { price: 1 }, v1)).statusCode, 400);
    assert.equal((await call('PUT', '/vendor/pricing/home/base', { price: 1 }, cust)).statusCode, 403);
    assert.equal((await call('GET', '/vendor/pricing/home')).statusCode, 401);
  });

  it('admin edits platform defaults; vendors with their own price keep it, the rest follow', async () => {
    await call('PUT', '/vendor/pricing/home/extra.oven', { price: 10 }, v1); // vendor 1 sets its own oven price
    const upd = await call('PUT', '/admin/pricing/home/extra.oven', { value: 25, description: 'Oven and hob deep clean' }, adminToken);
    assert.equal(upd.statusCode, 200, upd.body);
    assert.equal(optionOf(upd.json(), 'extras', 'oven').value, 25);
    const withOven = { category: 'home', selections: { ...home.selections, extras: ['oven'] } };
    const q = (await call('POST', '/bookings/quote', withOven, cust)).json();
    // vendor 1: 190 base (reset) + its own oven 10 = 200 -> +5 = 205 -> tax 16.40 -> 221 ; vendor 2: 190 + 25 = 215 -> 220 -> 17.60 -> 238
    assert.deepEqual(q.vendors.map((v: any) => [v.businessName, v.quote.total]), [['Store 1', 221.4], ['Store 2', 237.6]]);
    assert.equal(q.quote.total, 237.6); // platform reference follows the admin price
    assert.equal(optionOf((await call('GET', `/vendors/${v2Id}/pricing/home`)).json(), 'extras', 'oven').description, 'Oven and hob deep clean');
    assert.equal(optionOf((await call('GET', `/vendors/${v1Id}/pricing/home`)).json(), 'extras', 'oven').description, 'Oven and hob deep clean'); // text not overridden by v1
  });

  it('admin adds a new option and can switch one off', async () => {
    assert.equal((await call('PUT', '/admin/pricing/home/extra.balcony', { value: 45 }, adminToken)).statusCode, 400); // new option needs label + type
    assert.equal((await call('PUT', '/admin/pricing/home/Balcony', { label: 'x', type: 'surcharge', value: 1 }, adminToken)).statusCode, 400); // bad key
    const add = await call('PUT', '/admin/pricing/home/extra.balcony', { label: 'Balcony Cleaning', type: 'surcharge', value: 45, description: 'Sweep, mop and wipe the balcony' }, adminToken);
    assert.equal(add.statusCode, 200, add.body);
    const ex = optionOf(add.json(), 'extras', 'balcony');
    assert.equal(ex.label, 'Balcony Cleaning');
    assert.equal(ex.active, true);
    assert.equal(optionOf((await call('GET', '/pricing/home')).json(), 'extras', 'balcony').value, 45);
    const q = (await call('POST', '/bookings/quote', { category: 'home', selections: { ...home.selections, extras: ['balcony'] } }, cust)).json();
    assert.equal(q.quote.servicePrice, 235); // 190 + 45

    await call('PUT', '/admin/pricing/home/extra.balcony', { active: false }, adminToken);
    assert.equal((await call('POST', '/bookings/quote', { category: 'home', selections: { ...home.selections, extras: ['balcony'] } }, cust)).json().code, 'INVALID_OPTION');
    assert.equal(optionOf((await call('GET', '/admin/pricing/home', undefined, adminToken)).json(), 'extras', 'balcony').active, false); // admin still sees it

    // admin can add example car models for a vehicle size
    const lux = await call('PUT', '/admin/pricing/car/car_type.large', { examples: 'Chevy Suburban, Ford F-150, Toyota Sienna, GMC Yukon, Cadillac Escalade' }, adminToken);
    assert.equal(optionOf(lux.json(), 'carType', 'large').examples, 'Chevy Suburban, Ford F-150, Toyota Sienna, GMC Yukon, Cadillac Escalade');
    assert.equal((await call('PUT', '/admin/pricing/home/extra.oven', { value: 1 }, v1)).statusCode, 403);
    assert.equal((await call('GET', '/admin/pricing/home', undefined, v1)).statusCode, 403);
    assert.ok((await pool.query("SELECT count(*)::int AS n FROM admin_audit_log WHERE action = 'pricing.upsert'")).rows[0].n >= 4);
  });
});
