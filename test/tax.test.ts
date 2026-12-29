// Sales tax: the admin sets the rate of each city, customers pay the one at the address of the service. There is no platform fee.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import EmbeddedPostgres from 'embedded-postgres';
import type { FastifyInstance } from 'fastify';
import { applySql } from '../scripts/apply-sql';
import { stopPostgres } from '../scripts/stop-postgres';

const port = 8900 + Math.floor(Math.random() * 90);
const dataDir = mkdtempSync(path.join(tmpdir(), 'vega-pg13-'));
const pg = new EmbeddedPostgres({ databaseDir: dataDir, user: 'postgres', password: 'postgres', port, persistent: false });

let app: FastifyInstance;
let pool: typeof import('../src/db/pg').pool;
type M = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
const call = (method: M, url: string, payload?: unknown, token?: string, headers: Record<string, string> = {}) =>
  app.inject({ method, url: `/api/v1${url}`, payload: payload as object, headers: { ...headers, ...(token ? { authorization: `Bearer ${token}` } : {}) } });
const ok = async (...a: Parameters<typeof call>) => {
  const r = await call(...a);
  assert.ok(r.statusCode < 300, `${a[0]} ${a[1]} -> ${r.statusCode} ${r.body}`);
  return r.json();
};

const stamp = Date.now();
const password = 'Password123!';
const day = new Date(Date.now() + 36 * 3600 * 1000).toISOString().slice(0, 10);
let admin = '', vendor = '', cust = '', boy = '', boyId = '', vendorId = '', serviceId = '';

const DALLAS = { latitude: 32.7767, longitude: -96.797 };
const IRVING = { latitude: 32.814, longitude: -96.9489 }; // 9 miles from the centre of Dallas: inside its service area
const PLANO = { latitude: 33.0198, longitude: -96.6989 }; // 18 miles: inside as well
const AUSTIN = { latitude: 30.2672, longitude: -97.7431 };
const MIAMI = { latitude: 25.7617, longitude: -80.1918 };

const selections = { cleaningType: 'standard', bedrooms: '1', bathrooms: '1', footage: 'standard', extras: [] };
const service = () => ({ category: 'home', serviceId, selections });
const quote = (place: object) => ok('POST', '/bookings/quote', { ...service(), ...place });
const rateAt = async (place: object) => (await quote(place)).quote.taxRate;
const taxes = () => ok('GET', '/admin/taxes', undefined, admin);
const setTax = (city: string, state: string, rate: number | null) => ok('PUT', '/admin/taxes', { city, state, rate }, admin);
const order = (time: string, more: object) => ({ ...service(), vendorId, scheduledAt: `${day}T${time}:00.000Z`, ...more });

describe('sales tax of each city', () => {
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
    const home = (await call('GET', '/categories')).json().find((c: any) => c.key === 'home').id;

    const area = async (name: string, city: string, state: string, at: typeof DALLAS, radius: number) =>
      (await ok('POST', '/admin/areas', { name, city, state, coordinates: { lat: at.latitude, lng: at.longitude }, radius }, admin)).id as string;
    const downtown = await area('Downtown', 'Dallas', 'TX', DALLAS, 25);
    await area('Uptown', 'Dallas', 'Texas', { latitude: 32.8019, longitude: -96.8028 }, 5);
    const austin = await area('Austin Center', 'Austin', 'TX', AUSTIN, 15);

    vendorId = (await ok('POST', '/admin/vendors', {
      ownerName: 'Vee', email: `v${stamp}@example.com`, phone: '5551234567', businessName: 'Sparkle', categoryIds: [home], areaIds: [downtown], temporaryPassword: 'Temp1234ab',
    }, admin)).vendor.id;
    vendor = await login(`v${stamp}@example.com`, 'Temp1234ab');
    await ok('POST', '/vendor/locations', { name: 'Austin Center', city: 'Austin', state: 'TX', serviceRadius: 15 }, vendor);
    const added = await ok('POST', '/vendor/service-boys', { name: 'Sam Boy', email: `boy-${stamp}@example.com`, phone: '5559990001' }, vendor);
    boyId = added.id;
    boy = await login(`boy-${stamp}@example.com`, added.temporaryPassword);
    await ok('PATCH', '/service-boy/status', { isOnline: true }, boy);
    const request = await ok('POST', '/vendor/service-requests', { categoryId: home, serviceName: 'House Shine', description: 'd', price: 100, duration: 60, areaIds: [downtown, austin] }, vendor);
    serviceId = (await ok('PATCH', `/admin/service-requests/${request.id}/approve`, {}, admin)).serviceId;
    cust = (await ok('POST', '/auth/register', { email: `c${stamp}@example.com`, password, name: 'Cathy Customer', phone: '5550001111' })).token;
  });
  after(async () => {
    await app?.close();
    await pool?.end();
    await stopPostgres(pg, dataDir);
    setTimeout(() => process.exit(process.exitCode ?? 0), 1500).unref();
  });

  it('the admin sees every city with a service area and sets its rate', async () => {
    assert.deepEqual(await taxes(), {
      defaultRate: 0.08,
      cities: [{ city: 'Austin', state: 'TX', rate: null, areas: 1 }, { city: 'Dallas', state: 'TX', rate: null, areas: 2 }],
    });
    // one rate for both areas of Dallas, however city and state are written
    assert.deepEqual((await setTax(' dallas ', 'Texas', 0.0825)).cities[1], { city: 'Dallas', state: 'TX', rate: 0.0825, areas: 2 });
    const areas = (await ok('GET', '/admin/areas', undefined, admin)).map((a: any) => [a.name, a.taxRate, a.taxIsDefault]);
    assert.deepEqual(areas, [['Austin Center', 0.08, true], ['Downtown', 0.0825, false], ['Uptown', 0.0825, false]]);
    // a city that has no service area of its own
    assert.deepEqual((await setTax('Plano', 'TX', 0.07)).cities[2], { city: 'Plano', state: 'TX', rate: 0.07, areas: 0 });

    for (const bad of [{ rate: 8.25 }, { rate: -0.01 }, { rate: undefined }, { city: '  ' }, { city: '---' }, { state: undefined }]) {
      assert.equal((await call('PUT', '/admin/taxes', { city: 'Dallas', state: 'TX', rate: 0.08, ...bad }, admin)).statusCode, 400, JSON.stringify(bad));
    }
    for (const token of [cust, vendor, boy]) {
      assert.equal((await call('GET', '/admin/taxes', undefined, token)).statusCode, 403);
      assert.equal((await call('PUT', '/admin/taxes', { city: 'Dallas', state: 'TX', rate: 0 }, token)).statusCode, 403);
    }
    assert.equal((await call('GET', '/admin/taxes')).statusCode, 401);
    assert.equal((await taxes()).cities[1].rate, 0.0825);
  });

  it('the address decides: its own city, else the service area it lies in, else the default', async () => {
    assert.equal(await rateAt({ location: DALLAS, city: 'Dallas', state: 'TX' }), 0.0825);
    assert.equal(await rateAt({ location: DALLAS }), 0.0825); // the position is enough
    assert.equal(await rateAt({ location: IRVING, city: 'Irving', state: 'Texas' }), 0.0825); // no rate of its own
    assert.equal(await rateAt({ location: PLANO, city: 'Plano', state: 'Texas' }), 0.07); // its own rate, although the area of Dallas reaches there
    assert.equal(await rateAt({ location: AUSTIN, city: 'Austin', state: 'TX' }), 0.08); // the admin set nothing for Austin
    assert.equal(await rateAt({ location: DALLAS, city: 'Austin', state: 'Texas' }), 0.08); // also where the area of another city is nearer
    assert.equal(await rateAt({ location: MIAMI, city: 'Dallas', state: 'FL' }), 0.08); // another Dallas
    // the position is not known: the city, else the city the vendor works in
    assert.equal(await rateAt({ city: 'DALLAS', state: 'texas' }), 0.0825);
    assert.equal(await rateAt({ city: 'Plano', state: 'TX' }), 0.07);
    assert.equal(await rateAt({}), 0.0825);
    // the same for every vendor when they are compared
    const all = await ok('POST', '/bookings/quote', { category: 'home', selections, location: PLANO, city: 'Plano', state: 'TX' });
    assert.deepEqual([all.quote.taxRate, ...all.vendors.map((v: any) => v.quote.taxRate)], [0.07, 0.07]);
    const nowhere = await ok('POST', '/bookings/quote', { category: 'home', selections });
    assert.deepEqual([nowhere.quote.taxRate, ...nowhere.vendors.map((v: any) => v.quote.taxRate)], [0.08, 0.0825]);
  });

  it('is exact to the cent, can be 0%, and is a line of its own', async () => {
    const { quote: q } = await quote({ location: DALLAS });
    assert.deepEqual([q.servicePrice, q.tax, q.total], [100, 8.25, 108.25]);
    assert.deepEqual(q.lines.map((l: any) => [l.kind, l.label, l.amount]), [['base', 'Standard Cleaning', 100], ['tax', 'Sales tax (8.25%)', 8.25]]);
    assert.equal('platformFee' in q, false);
    await setTax('Austin', 'TX', 0);
    const free = (await quote({ location: AUSTIN })).quote;
    assert.deepEqual([free.total, free.lines.at(-1)], [100, { kind: 'tax', label: 'Sales tax (0%)', amount: 0 }]);
    await setTax('Austin', 'TX', 0.08875);
    assert.equal((await quote({ location: AUSTIN })).quote.lines.at(-1).label, 'Sales tax (8.875%)');

    // half a cent goes up: compared with whole numbers, which have no rounding errors
    const { withTax } = await import('../src/modules/bookings/pricing');
    assert.equal(withTax(20, 0.08875, []).tax, 1.78);
    for (const rate of [0.0825, 0.08875, 0.07, 0.0475, 0.10625, 0.092375]) {
      for (let cents = 100; cents <= 60000; cents += 5) {
        const exact = Math.floor((cents * Math.round(rate * 1e6) + 500000) / 1e6);
        const { tax, total } = withTax(cents / 100, rate, []);
        assert.deepEqual([Math.round(tax * 100), Math.round(total * 100)], [exact, cents + exact], `${cents} cents at ${rate}`);
      }
    }
  });

  it('is the same in the quote, with a coupon and in the booking, for every portal', async () => {
    await ok('POST', '/admin/coupons', { code: 'TEN', title: 'Ten off', discountType: 'fixed', value: 10, expiresOn: day }, admin);
    const place = { location: IRVING, city: 'Irving', state: 'Texas' };
    const shown = (await quote(place)).vendors[0].quote.total;
    const reduced = await ok('POST', '/bookings/coupon', { ...service(), vendorId, couponCode: 'TEN', ...place }, cust);
    assert.deepEqual([shown, reduced.total, reduced.taxRate], [108.25, 97.43, 0.0825]); // 90 + 7.425
    const address = { line: '5 Story Rd', city: 'Irving', state: 'Texas', ...IRVING };
    const b = await ok('POST', '/bookings', order('10:00', { address, couponCode: 'TEN', total: reduced.total }), cust);
    const price = { servicePrice: 100, discount: 10, platformFee: 0, taxRate: 0.0825, tax: 7.43, total: 97.43 };
    assert.deepEqual(b.priceBreakdown, price);

    // an address without a position: the place of the quote counts
    const typed = await ok('POST', '/bookings', order('11:00', { address: { line: '7 Unknown Rd' }, location: AUSTIN, total: 108.88 }), cust);
    assert.deepEqual([typed.priceBreakdown.taxRate, typed.priceBreakdown.tax], [0.08875, 8.88]);
    // but it never replaces what is known of the address
    const other = await ok('POST', '/bookings', order('12:00', { address, location: AUSTIN }), cust);
    assert.equal(other.priceBreakdown.taxRate, 0.0825);

    // the booking keeps its tax when the admin changes the rate
    await setTax('Dallas', 'TX', 0.09);
    assert.equal(await rateAt(place), 0.09);
    assert.deepEqual((await ok('GET', `/bookings/${b.id}`, undefined, cust)).priceBreakdown, price);
    assert.deepEqual((await ok('GET', `/vendor/bookings/${b.id}`, undefined, vendor)).priceBreakdown, price);
    assert.deepEqual((await ok('GET', `/admin/bookings/${b.id}`, undefined, admin)).priceBreakdown, price);
    await ok('PATCH', `/vendor/bookings/${b.id}/accept`, {}, vendor);
    await ok('PATCH', `/vendor/bookings/${b.id}/assign`, { serviceBoyId: boyId }, vendor);
    const job = (await ok('GET', '/service-boy/jobs/assigned', undefined, boy)).find((j: any) => j.id === b.id);
    assert.deepEqual([job.amount, job.amountToCollect, job.tax], [100, 97.43, 7.43]);
  });

  it('nobody pays another price than the one on the button', async () => {
    const address = { line: '5 Story Rd', city: 'Irving', state: 'Texas', ...IRVING };
    const before = (await ok('GET', '/bookings', undefined, cust)).length;
    const late = await call('POST', '/bookings', order('14:00', { address, total: 108.25 }), cust); // seen before the rate changed
    assert.equal(late.statusCode, 409);
    assert.match(late.json().message, /The price has changed\. It is now \$109\.00\./);
    assert.equal((await ok('GET', '/bookings', undefined, cust)).length, before);

    const key = { 'idempotency-key': 'tax-order' };
    const b = await ok('POST', '/bookings', order('14:00', { address, total: 109 }), cust, key);
    await setTax('Dallas', 'TX', 0.1);
    // the answer got lost and the app sends it again: it is booked already, whatever the price is now
    const again = await ok('POST', '/bookings', order('14:00', { address, total: 109 }), cust, key);
    assert.deepEqual([again.id, again.totalAmount], [b.id, 109]);
  });

  it('a new area of the city has the rate at once; a city without a rate has the default', async () => {
    await ok('POST', '/vendor/locations', { name: 'Deep Ellum', city: 'Dallas', state: 'Texas', coordinates: { lat: 32.7843, lng: -96.7818 }, serviceRadius: 5 }, vendor);
    const dallas = async () => (await taxes()).cities.find((c: any) => c.city === 'Dallas');
    assert.deepEqual(await dallas(), { city: 'Dallas', state: 'TX', rate: 0.1, areas: 3 });
    await setTax('Dallas', 'TX', null);
    assert.equal((await dallas()).rate, null);
    assert.equal(await rateAt({ location: DALLAS, city: 'Dallas', state: 'TX' }), 0.08);
    await ok('PUT', '/admin/settings', { taxRate: 0.05 }, admin);
    assert.equal(await rateAt({ location: DALLAS }), 0.05);
    assert.equal((await call('PUT', '/admin/settings', { taxRate: 5 }, admin)).statusCode, 400);
    // without a rate and without an area it is no city of ours any more
    await setTax('Plano', 'TX', null);
    assert.deepEqual((await taxes()).cities.map((c: any) => c.city), ['Austin', 'Dallas']);
  });

  it('there is no platform fee; bookings made while there was one keep it', async () => {
    assert.equal('platformFee' in (await ok('GET', '/admin/settings', undefined, admin)), false);
    assert.equal((await call('PUT', '/admin/settings', { platformFee: 5 }, admin)).statusCode, 400);
    assert.equal('platformFee' in (await ok('GET', '/pricing/home')), false);
    const { id } = (await ok('GET', '/bookings', undefined, cust))[0];
    await pool.query('UPDATE bookings SET subtotal = 100, discount = 0, platform_fee = 5, tax = 8.4, tax_rate = NULL, total = 113.4 WHERE id = $1', [id]);
    const old = await ok('GET', `/bookings/${id}`, undefined, cust);
    assert.deepEqual(old.priceBreakdown, { servicePrice: 100, discount: 0, platformFee: 5, taxRate: null, tax: 8.4, total: 113.4 });
  });
});
