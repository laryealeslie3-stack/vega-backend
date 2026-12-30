// Location: every vendor whose radius (miles) covers the customer is found, and booking uses date, time and place.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import EmbeddedPostgres from 'embedded-postgres';
import type { FastifyInstance } from 'fastify';
import { applySql } from '../scripts/apply-sql';
import { stopPostgres } from '../scripts/stop-postgres';

const port = 8600 + Math.floor(Math.random() * 300);
const dataDir = mkdtempSync(path.join(tmpdir(), 'vega-pg10-'));
const pg = new EmbeddedPostgres({ databaseDir: dataDir, user: 'postgres', password: 'postgres', port, persistent: false });

let app: FastifyInstance;
let pool: typeof import('../src/db/pg').pool;
type M = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
const call = (method: M, url: string, payload?: unknown, token?: string) =>
  app.inject({ method, url: `/api/v1${url}`, payload: payload as object, headers: token ? { authorization: `Bearer ${token}` } : undefined });

const stamp = Date.now();
const password = 'Password123!';
let admin = '', cust = '', home = '', car = '';
const vendors: Record<string, { id: string; token: string; serviceId: string }> = {};
const areas: Record<string, string> = {};
// about 0, 8 and 11 miles north of the areas (1 degree of latitude = 69 miles)
const here = { latitude: 12.8508, longitude: 77.6714 };
const eightMiles = { latitude: 12.8508 + 8 / 69.1, longitude: 77.6714 };
const elevenMiles = { latitude: 12.8508 + 11 / 69.1, longitude: 77.6714 };
const at = (p: { latitude: number; longitude: number }) => `latitude=${p.latitude}&longitude=${p.longitude}`;
const selections = { cleaningType: 'standard', bedrooms: '1', bathrooms: '1', footage: 'standard', extras: [] };
const day = new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10);
const names = async (p: typeof here, extra = '') => (await call('GET', `/services?${at(p)}${extra}`)).json().map((s: any) => s.name).sort();
const book = (vendor: string, scheduledAt: string, where: typeof here = here) =>
  call('POST', '/bookings', { category: 'home', serviceId: vendors[vendor].serviceId, vendorId: vendors[vendor].id, selections, scheduledAt, address: { line: '1 Main Rd', ...where } }, cust);

describe('services by location', () => {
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
    const cats = (await call('GET', '/categories')).json();
    home = cats.find((c: any) => c.key === 'home').id;
    car = cats.find((c: any) => c.key === 'car').id;
    // three areas on almost the same spot, each with its own vendor; one area without a position
    const spots: Record<string, object> = {
      a: { coordinates: { lat: 12.850795, lng: 77.671559 }, radius: 10 },
      b: { coordinates: { lat: 12.850821, lng: 77.671414 }, radius: 10 },
      c: { coordinates: { lat: 12.8509, lng: 77.6715 }, radius: 10 },
      nowhere: { radius: 10 },
    };
    for (const [name, spot] of Object.entries(spots)) areas[name] = (await call('POST', '/admin/areas', { name, city: 'Bengaluru', state: 'KA', ...spot }, admin)).json().id;
    for (const [name, area, price, team] of [['Alpha', 'a', 120, true], ['Beta', 'b', 100, true], ['NoTeam', 'c', 50, false], ['Unmapped', 'nowhere', 60, true]] as const) {
      const email = `${name.toLowerCase()}${stamp}@example.com`;
      const v = await call('POST', '/admin/vendors', { ownerName: name, email, phone: '5551234567', businessName: name, categoryIds: [home], areaIds: [areas[area]], temporaryPassword: 'Temp1234ab' }, admin);
      const token = await login(email, 'Temp1234ab');
      if (team) await call('POST', '/vendor/service-boys', { name: 'Boy', email: `boy-${email}`, phone: '5559990000' }, token);
      const r = await call('POST', '/vendor/service-requests', { categoryId: home, serviceName: `${name} Clean`, description: 'd', price, duration: 60, areaIds: [areas[area]] }, token);
      const ok = await call('PATCH', `/admin/service-requests/${r.json().id}/approve`, {}, admin);
      vendors[name] = { id: v.json().vendor.id, token, serviceId: ok.json().serviceId };
    }
    cust = (await call('POST', '/auth/register', { email: `c${stamp}@example.com`, password, name: 'Cathy Customer', phone: '5550001111' })).json().token;
  });
  after(async () => {
    await app?.close();
    await pool?.end();
    await stopPostgres(pg, dataDir);
    setTimeout(() => process.exit(process.exitCode ?? 0), 1500).unref();
  });


  it('finds the vendors of every area that covers the customer, in miles', async () => {
    assert.deepEqual(await names(here), ['Alpha Clean', 'Beta Clean']); // not only the nearest area; no team or no position = not bookable
    assert.deepEqual(await names(eightMiles), ['Alpha Clean', 'Beta Clean']); // 8 miles = 12.9 km: outside when the radius was read as km
    assert.deepEqual(await names(elevenMiles), []);
    assert.deepEqual(await names(here, `&categoryId=${car}`), []);
    assert.equal((await call('GET', '/services?latitude=1')).statusCode, 400);
    const list = (await call('GET', `/vendors?${at(eightMiles)}`)).json();
    assert.deepEqual(list.map((v: any) => v.businessName).sort(), ['Alpha', 'Beta']);
    const detail = (p: typeof here) => call('GET', `/services/${vendors.Alpha.serviceId}?${at(p)}`);
    assert.equal((await detail(here)).json().isInLocation, true);
    assert.equal((await detail(elevenMiles)).json().isInLocation, false);
    const saved = (await call('PUT', '/me/location', eightMiles, cust)).json();
    assert.ok(saved.area.distanceMiles > 7.9 && saved.area.distanceMiles < 8.1, JSON.stringify(saved));
  });

  it("a vendor's own radius wins over the radius of the area", async () => {
    await call('PUT', `/vendor/locations/${areas.a}`, { serviceRadius: 5 }, vendors.Alpha.token);
    assert.deepEqual(await names(eightMiles), ['Beta Clean']);
    await call('PUT', `/vendor/locations/${areas.a}`, { serviceRadius: 10 }, vendors.Alpha.token);
    assert.deepEqual(await names(eightMiles), ['Alpha Clean', 'Beta Clean']);
  });

  it('a new radius of the admin counts for vendors who added the area with its old radius', async () => {
    const area = (await call('POST', '/admin/areas', { name: 'Wide', city: 'Bengaluru', state: 'KA', coordinates: { lat: here.latitude, lng: here.longitude }, radius: 10 }, admin)).json();
    const added = await call('POST', '/vendor/locations', { name: 'Wide', city: 'Bengaluru', state: 'KA', radius: 10 }, vendors.Alpha.token);
    assert.deepEqual([added.json().serviceRadius, added.json().areaIsActive], [10, true], added.body);
    await call('PUT', `/admin/areas/${area.id}`, { radius: 15 }, admin);
    const mine = async () => (await call('GET', '/vendor/locations', undefined, vendors.Alpha.token)).json().find((l: any) => l.id === area.id);
    assert.equal((await mine()).serviceRadius, 15);
    // the services he has can be offered there too
    assert.deepEqual(await names(elevenMiles), []);
    assert.equal((await call('PUT', `/vendor/services/${vendors.Alpha.serviceId}`, { areaIds: [areas.a, area.id] }, vendors.Alpha.token)).statusCode, 200);
    assert.deepEqual(await names(elevenMiles), ['Alpha Clean']);
    await call('PATCH', `/admin/areas/${area.id}/toggle`, {}, admin);
    assert.equal((await mine()).areaIsActive, false);
    assert.deepEqual(await names(elevenMiles), []);
    await call('DELETE', `/admin/areas/${area.id}?force=true`, undefined, admin);
  });

  it('compares real services, by price and by the chosen time', async () => {
    const quote = (extra: object) => call('POST', '/bookings/quote', { category: 'home', selections, location: here, ...extra });
    const offers = (await quote({})).json().vendors;
    assert.deepEqual(offers.map((v: any) => [v.name, v.price, v.serviceId, v.isAvailable]), [
      ['Beta', 100, vendors.Beta.serviceId, true], ['Alpha', 120, vendors.Alpha.serviceId, true],
    ]);
    const slots = async (q: string) => (await call('GET', `/availability?date=${day}&${q}`)).json();
    const category = `category=home&${at(here)}`;
    const [first, ...rest] = (await slots(category)).slots;
    assert.equal(first.available, true);

    // a booking outside the vendor's area is refused, inside it is accepted
    const far = await book('Beta', first.startsAt, elevenMiles);
    assert.equal(far.statusCode, 409);
    assert.equal(far.json().code, 'OUTSIDE_SERVICE_AREA');
    assert.equal((await book('Beta', first.startsAt)).statusCode, 201);
    // Beta is busy then, Alpha is still free: the slot stays open for the category
    const now = (await quote({ scheduledAt: first.startsAt })).json().vendors;
    assert.deepEqual(now.map((v: any) => [v.name, v.isAvailable]), [['Beta', false], ['Alpha', true]]);
    assert.equal((await slots(category)).slots[0].available, true);
    assert.equal((await slots(`serviceId=${vendors.Beta.serviceId}`)).slots[0].available, false);

    // a full day suggests the next free slots
    for (const s of rest) assert.equal((await book('Beta', s.startsAt)).statusCode, 201);
    const full = await slots(`serviceId=${vendors.Beta.serviceId}`);
    assert.ok(full.slots.every((s: any) => !s.available));
    assert.equal(full.nextAvailable.length, 3);
    assert.ok(full.nextAvailable[0].date > day);
    assert.equal((await slots(`category=car&${at(here)}`)).slots.length, 0);
    assert.equal((await call('GET', `/availability?date=${day}`)).statusCode, 400);
  });
});
