// Service-boy basics: profile, online switch, location. Own throwaway PostgreSQL + migrations.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import EmbeddedPostgres from 'embedded-postgres';
import type { FastifyInstance } from 'fastify';
import { applySql } from '../scripts/apply-sql';

const port = 6400 + Math.floor(Math.random() * 300);
const dataDir = mkdtempSync(path.join(tmpdir(), 'vega-pg3-'));
const pg = new EmbeddedPostgres({ databaseDir: dataDir, user: 'postgres', password: 'postgres', port, persistent: false });

let app: FastifyInstance;
let pool: typeof import('../src/db/pg').pool;

type M = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
const call = (method: M, url: string, payload?: unknown, token?: string) =>
  app.inject({
    method,
    url: `/api/v1${url}`,
    payload: payload as object,
    headers: token ? { authorization: `Bearer ${token}` } : undefined,
  });

const stamp = Date.now();
const password = 'Password123!';
const boyEmail = `boy${stamp}@example.com`;
let adminToken = '';
let vendorToken = '';
let boyToken = '';
let boyId = '';

describe('service boy portal basics', () => {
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

    // an approved vendor (admin "Add New Vendor") that owns the service boy
    const cat = (await call('GET', '/categories')).json()[0].id;
    const area = (await call('POST', '/admin/areas', { name: 'Manhattan', city: 'New York', state: 'NY' }, adminToken)).json().id;
    const vendor = await call('POST', '/admin/vendors', {
      ownerName: 'Vee', email: `v${stamp}@example.com`, phone: '5551234567', businessName: 'Sparkle', categoryIds: [cat], areaIds: [area], temporaryPassword: 'Temp1234ab',
    }, adminToken);
    assert.equal(vendor.statusCode, 201, vendor.body);
    vendorToken = (await call('POST', '/auth/login', { email: `v${stamp}@example.com`, password: 'Temp1234ab' })).json().token;

    const boy = await call('POST', '/vendor/service-boys', { name: 'Sam Boy', email: boyEmail, phone: '5559990000' }, vendorToken);
    assert.equal(boy.statusCode, 201, boy.body);
    boyId = boy.json().id;
    const login = await call('POST', '/auth/login', { email: boyEmail, password: boy.json().temporaryPassword });
    assert.equal(login.json().user.role, 'serviceBoy');
    boyToken = login.json().token;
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

  it('is only for service boys', async () => {
    assert.equal((await call('GET', '/service-boy/profile')).statusCode, 401);
    assert.equal((await call('GET', '/service-boy/profile', undefined, vendorToken)).statusCode, 403);
    assert.equal((await call('GET', '/service-boy/profile', undefined, adminToken)).statusCode, 403);
  });

  it('profile: shows the service boy and the vendor they work for; name and phone can be edited', async () => {
    const p = (await call('GET', '/service-boy/profile', undefined, boyToken)).json();
    assert.equal(p.name, 'Sam Boy');
    assert.equal(p.email, boyEmail);
    assert.equal(p.vendorName, 'Sparkle');
    assert.equal(p.isOnline, false);
    assert.equal(p.status, 'active');
    assert.equal(p.completedJobs, 0);
    assert.equal(p.rating, 0);

    const upd = await call('PUT', '/service-boy/profile', { name: 'Samuel Boy', phone: '5558887777' }, boyToken);
    assert.equal(upd.statusCode, 200, upd.body);
    assert.equal(upd.json().name, 'Samuel Boy');
    assert.equal(upd.json().phone, '5558887777');
    assert.equal((await call('PUT', '/service-boy/profile', { phone: '1' }, boyToken)).statusCode, 400);
    assert.equal((await call('PUT', '/service-boy/profile', { avatar: 'not-a-url' }, boyToken)).statusCode, 400);
    // email and vendor cannot be changed from the app
    const same = await call('PUT', '/service-boy/profile', { name: 'Samuel Boy', email: 'x@y.com' } as any, boyToken);
    assert.equal(same.json().email, boyEmail);
  });

  it('go online / offline is saved and visible to the vendor and admin', async () => {
    const on = await call('PATCH', '/service-boy/status', { isOnline: true }, boyToken);
    assert.equal(on.statusCode, 200, on.body);
    assert.equal(on.json().isOnline, true);
    assert.equal((await call('GET', '/vendor/service-boys', undefined, vendorToken)).json()[0].isOnline, true);
    assert.equal((await call('GET', '/admin/service-boys', undefined, adminToken)).json()[0].isOnline, true);
    assert.equal((await call('GET', '/service-boy/profile', undefined, boyToken)).json().isOnline, true);

    assert.equal((await call('PATCH', '/service-boy/status', { isOnline: false }, boyToken)).json().isOnline, false);
    assert.equal((await call('PATCH', '/service-boy/status', { isOnline: 'yes' }, boyToken)).statusCode, 400);
    assert.equal((await call('PATCH', '/service-boy/status', {}, boyToken)).statusCode, 400);
  });

  it('location: stores the latest coordinates and validates ranges', async () => {
    const ok = await call('POST', '/service-boy/location', { latitude: 40.7128, longitude: -74.006 }, boyToken);
    assert.equal(ok.statusCode, 200, ok.body);
    assert.equal(ok.json().message, 'Location updated');
    const row = (await pool.query('SELECT latitude, longitude, last_seen_at FROM service_boys WHERE id = $1', [boyId])).rows[0];
    assert.equal(Number(row.latitude), 40.7128);
    assert.equal(Number(row.longitude), -74.006);
    assert.ok(row.last_seen_at);

    await call('POST', '/service-boy/location', { latitude: 41.1, longitude: -73.9 }, boyToken); // newest wins
    assert.equal(Number((await pool.query('SELECT latitude FROM service_boys WHERE id = $1', [boyId])).rows[0].latitude), 41.1);

    assert.equal((await call('POST', '/service-boy/location', { latitude: 91, longitude: 0 }, boyToken)).statusCode, 400);
    assert.equal((await call('POST', '/service-boy/location', { latitude: 0, longitude: 181 }, boyToken)).statusCode, 400);
    assert.equal((await call('POST', '/service-boy/location', { latitude: 'a', longitude: 1 }, boyToken)).statusCode, 400);
    assert.equal((await call('POST', '/service-boy/location', {}, boyToken)).statusCode, 400);
  });

  it('a deactivated service boy is locked out', async () => {
    const boys = (await call('GET', '/vendor/service-boys', undefined, vendorToken)).json();
    await call('PUT', `/vendor/service-boys/${boys[0].id}`, { status: 'inactive' }, vendorToken);
    assert.equal((await call('GET', '/service-boy/profile', undefined, boyToken)).statusCode, 401);
    assert.equal((await call('POST', '/auth/login', { email: boyEmail, password: 'whatever' })).statusCode, 401);
  });
});
