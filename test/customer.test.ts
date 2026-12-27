// Customer extras: saved location, saved addresses, enterprise office quote requests.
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
let adminToken = '', custA = '', custB = '', areaId = '';

describe('customer extras', () => {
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
    custA = (await call('POST', '/auth/register', { email: `a${stamp}@example.com`, password, name: 'Customer A', phone: '5550001111' })).json().token;
    custB = (await call('POST', '/auth/register', { email: `b${stamp}@example.com`, password, name: 'Customer B' })).json().token;
    // an area with coordinates and a 10 km radius around lower Manhattan
    areaId = (await call('POST', '/admin/areas', { name: 'Manhattan', city: 'New York', state: 'NY', coordinates: { lat: 40.7831, lng: -73.9712 }, radius: 10 }, adminToken)).json().id;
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

  it('is for signed-in customers only', async () => {
    assert.equal((await call('GET', '/me/addresses')).statusCode, 401);
    assert.equal((await call('GET', '/me/addresses', undefined, adminToken)).statusCode, 403);
    assert.equal((await call('PUT', '/me/location', { latitude: 1, longitude: 1 }, adminToken)).statusCode, 403);
    assert.equal((await call('POST', '/quote-requests', {}, adminToken)).statusCode, 403);
  });

  it('location: saved after the permission; says which service area it falls in', async () => {
    assert.equal((await call('GET', '/me/location', undefined, custA)).statusCode, 404); // nothing yet
    const inside = await call('PUT', '/me/location', { latitude: 40.75, longitude: -73.98 }, custA);
    assert.equal(inside.statusCode, 200, inside.body);
    assert.equal(inside.json().latitude, 40.75);
    assert.equal(inside.json().area.id, areaId);
    assert.equal(inside.json().area.name, 'Manhattan');
    assert.ok(inside.json().area.distanceKm < 10);
    assert.ok(inside.json().updatedAt);

    const outside = await call('PUT', '/me/location', { latitude: 42.36, longitude: -71.06 }, custA); // Boston
    assert.equal(outside.json().area, null);
    assert.equal((await call('GET', '/me/location', undefined, custA)).json().latitude, 42.36);
    assert.equal((await call('GET', '/me/location', undefined, custB)).statusCode, 404); // per customer

    assert.equal((await call('PUT', '/me/location', { latitude: 91, longitude: 0 }, custA)).statusCode, 400);
    assert.equal((await call('PUT', '/me/location', { latitude: 'x', longitude: 0 }, custA)).statusCode, 400);
    // an inactive area is never matched
    await call('PATCH', `/admin/areas/${areaId}/toggle`, {}, adminToken);
    assert.equal((await call('PUT', '/me/location', { latitude: 40.75, longitude: -73.98 }, custA)).json().area, null);
  });

  it('saved addresses: first is the default, choosing a default clears the others', async () => {
    assert.deepEqual((await call('GET', '/me/addresses', undefined, custA)).json(), []);
    const home = await call('POST', '/me/addresses', { address: '123 Main St, Apt 4B', city: 'New York', state: 'NY', pincode: '10001', landmark: 'Near the park' }, custA);
    assert.equal(home.statusCode, 201, home.body);
    assert.equal(home.json().label, 'Home'); // default label
    assert.equal(home.json().isDefault, true); // first address
    assert.equal(home.json().address, '123 Main St, Apt 4B');
    assert.equal(home.json().landmark, 'Near the park');
    assert.equal(home.json().userId, undefined);

    const work = await call('POST', '/me/addresses', { label: 'Work', address: '456 Tech Park, Floor 3', coordinates: { lat: 40.71, lng: -74.0 } }, custA);
    assert.equal(work.json().isDefault, false);
    assert.deepEqual(work.json().coordinates, { lat: 40.71, lng: -74 });

    const other = await call('POST', '/me/addresses', { label: 'Other', address: '789 Business Center', isDefault: true }, custA);
    assert.equal(other.json().isDefault, true);
    let list = (await call('GET', '/me/addresses', undefined, custA)).json();
    assert.deepEqual(list.map((a: any) => [a.label, a.isDefault]), [['Other', true], ['Home', false], ['Work', false]]);

    // make Work the default via edit
    const edit = await call('PUT', `/me/addresses/${work.json().id}`, { isDefault: true, landmark: 'Lobby B' }, custA);
    assert.equal(edit.json().isDefault, true);
    assert.equal(edit.json().landmark, 'Lobby B');
    assert.equal(edit.json().address, '456 Tech Park, Floor 3'); // untouched
    list = (await call('GET', '/me/addresses', undefined, custA)).json();
    assert.equal(list.filter((a: any) => a.isDefault).length, 1);
    assert.equal(list[0].label, 'Work');

    // deleting the default promotes the newest remaining address
    assert.equal((await call('DELETE', `/me/addresses/${work.json().id}`, undefined, custA)).statusCode, 200);
    list = (await call('GET', '/me/addresses', undefined, custA)).json();
    assert.deepEqual(list.map((a: any) => [a.label, a.isDefault]), [['Other', true], ['Home', false]]);
  });

  it('addresses are private and validated', async () => {
    const mine = (await call('GET', '/me/addresses', undefined, custA)).json()[0].id;
    assert.equal((await call('GET', '/me/addresses', undefined, custB)).json().length, 0);
    assert.equal((await call('PUT', `/me/addresses/${mine}`, { label: 'Hacked' }, custB)).statusCode, 404);
    assert.equal((await call('DELETE', `/me/addresses/${mine}`, undefined, custB)).statusCode, 404);
    assert.equal((await call('POST', '/me/addresses', { address: '' }, custA)).statusCode, 400);
    assert.equal((await call('POST', '/me/addresses', { label: 'X' }, custA)).statusCode, 400);
    assert.equal((await call('DELETE', '/me/addresses/not-a-uuid', undefined, custA)).statusCode, 400);
    assert.ok((await call('DELETE', `/me/addresses/${mine}`, undefined, custA)).body.length > 0); // JSON body, never empty
  });

  it('enterprise office quote request: stored, and visible to the customer and the admin', async () => {
    const created = await call('POST', '/quote-requests', {
      approxSquareFootage: '25,000 sq ft', floors: 3, restrooms: 12, specialRequirements: 'Server rooms, kitchen', contactMethod: 'email',
    }, custA);
    assert.equal(created.statusCode, 201, created.body);
    const q = created.json();
    assert.equal(q.approxSquareFootage, '25,000 sq ft');
    assert.equal(q.floors, 3);
    assert.equal(q.restrooms, 12);
    assert.equal(q.contactMethod, 'email');
    assert.equal(q.status, 'new');
    assert.equal(q.categoryName, 'Office Cleaning');
    assert.equal(q.customerName, 'Customer A');
    assert.equal(q.customerEmail, `a${stamp}@example.com`);

    // every field is optional in the form; phone is the default contact method
    const bare = await call('POST', '/quote-requests', {}, custA);
    assert.equal(bare.statusCode, 201);
    assert.equal(bare.json().contactMethod, 'phone');
    assert.equal(bare.json().floors, null);

    assert.equal((await call('POST', '/quote-requests', { floors: 0 }, custA)).statusCode, 400);
    assert.equal((await call('POST', '/quote-requests', { contactMethod: 'fax' }, custA)).statusCode, 400);

    assert.equal((await call('GET', '/quote-requests', undefined, custA)).json().length, 2);
    assert.equal((await call('GET', '/quote-requests', undefined, custB)).json().length, 0);
    const admin = (await call('GET', '/admin/quote-requests', undefined, adminToken)).json();
    assert.equal(admin.length, 2);
    assert.equal(admin[1].specialRequirements, 'Server rooms, kitchen'); // newest first
    assert.equal((await call('GET', '/admin/quote-requests?status=closed', undefined, adminToken)).json().length, 0);
    assert.equal((await call('GET', '/admin/quote-requests', undefined, custA)).statusCode, 403);
  });
});
