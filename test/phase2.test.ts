// Integration test for vendors / catalog / admin, following the app screens:
//   vendor-register.tsx, admin/add-vendor.tsx, vendor-requests, add-service-request.tsx, service-requests.
// Spins up a throwaway embedded PostgreSQL, applies db/migrations, then drives the HTTP API.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import EmbeddedPostgres from 'embedded-postgres';
import type { FastifyInstance } from 'fastify';
import { applySql } from '../scripts/apply-sql';
import { stopPostgres } from '../scripts/stop-postgres';

const port = 6000 + Math.floor(Math.random() * 300);
const dataDir = mkdtempSync(path.join(tmpdir(), 'vega-pg2-'));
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
const vendorEmail = `vendor${stamp}@example.com`;
const adminEmail = `admin${stamp}@example.com`;

let adminToken = '';
let homeCat = '';
let carCat = '';
let manhattan = '';
let brooklyn = '';
let vendorId = '';
let vendorToken = '';
let requestId = '';
let serviceId = '';

// exactly what the 4-step vendor-register form collects
const applyPayload = (email: string, over: Record<string, unknown> = {}) => ({
  ownerName: 'Vee Vendor',
  email,
  phone: '5551234567',
  password,
  businessName: 'Sparkle Co',
  businessDescription: 'We provide reliable home and car cleaning with five years of experience.',
  yearsInBusiness: '5',
  licenseNumber: 'LIC-123',
  categoryIds: [homeCat, carCat],
  areaIds: [manhattan, brooklyn],
  ...over,
});

describe('vendors, catalog, admin (screen-aligned)', () => {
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
    await db.one('fn_user_create', [adminEmail, await hashPassword(password), 'Admin', null, 'admin', null, null, true, false]);
    adminToken = (await call('POST', '/auth/login', { email: adminEmail, password, role: 'admin' })).json().token;
  });
  after(async () => {
    await app?.close();
    await pool?.end();
    await stopPostgres(pg, dataDir);
    // a slow Postgres shutdown must not keep the test process alive
    setTimeout(() => process.exit(process.exitCode ?? 0), 1500).unref();
  });

  it('public lists the sign-up form needs: categories (seeded) and areas (admin-created)', async () => {
    const cats = (await call('GET', '/categories')).json();
    assert.deepEqual(cats.map((c: any) => c.name), ['Home Cleaning', 'Office Cleaning', 'Car Cleaning']);
    assert.equal(cats[0].icon, 'home-outline');
    assert.deepEqual(cats.map((c: any) => c.key), ['home', 'office', 'car']); // the bookable flows
    assert.equal(cats[0].slug, 'home-cleaning');
    homeCat = cats[0].id;
    carCat = cats[2].id;

    assert.equal((await call('GET', '/areas')).json().length, 0); // nothing seeded: admin defines areas
    const a1 = await call('POST', '/admin/areas', { name: 'Manhattan', city: 'New York', state: 'NY', pincode: '10001' }, adminToken);
    const a2 = await call('POST', '/admin/areas', { name: 'Brooklyn', city: 'New York', state: 'NY', pincode: '11201' }, adminToken);
    assert.equal(a1.statusCode, 201);
    manhattan = a1.json().id;
    brooklyn = a2.json().id;
    const areas = (await call('GET', '/areas')).json();
    assert.equal(areas.length, 2);
    assert.equal(areas[0].zipCode, areas[0].pincode); // vendor-register shows `zipCode`
  });

  it('vendor application validates with the form messages', async () => {
    const bad = async (over: Record<string, unknown>, msg: RegExp) => {
      const r = await call('POST', '/vendor/register', applyPayload(`x${stamp}@example.com`, over));
      assert.equal(r.statusCode, 400, JSON.stringify(over));
      assert.match(r.json().message, msg);
    };
    await bad({ businessDescription: 'too short' }, /at least 20 characters/);
    await bad({ phone: '12345' }, /valid phone number/);
    await bad({ password: '12345' }, /at least 6 characters/);
    await bad({ categoryIds: [] }, /at least one service category/);
    await bad({ areaIds: [] }, /at least one serviceable area/);
    await bad({ ownerName: '' }, /full name/);
    await bad({ categoryIds: ['11111111-1111-4111-8111-111111111111'] }, /categories are not available/);
  });

  it('vendor applies (no GST/address needed) and cannot log in until approved', async () => {
    const res = await call('POST', '/vendor/register', applyPayload(vendorEmail));
    assert.equal(res.statusCode, 201, res.body);
    assert.equal(res.json().status, 'pending');
    assert.equal(res.json().token, undefined); // the app sends them to the login screen
    vendorId = res.json().vendorId;

    assert.equal((await call('POST', '/vendor/register', applyPayload(vendorEmail))).statusCode, 409);
    const login = await call('POST', '/auth/login', { email: vendorEmail, password, role: 'vendor' });
    assert.equal(login.statusCode, 403);
    assert.equal(login.json().code, 'VENDOR_PENDING');
    assert.match(login.json().message, /2-3 business days/);
  });

  it('admin sees the application in the vendor-request screens shape', async () => {
    const list = (await call('GET', '/admin/vendor-requests?status=pending', undefined, adminToken)).json();
    assert.equal(list.length, 1);
    const r = list[0];
    assert.equal(r.contactInfo.ownerName, 'Vee Vendor');
    assert.equal(r.contactInfo.email, vendorEmail);
    assert.equal(r.businessInfo.businessName, 'Sparkle Co');
    assert.equal(r.businessInfo.registrationNumber, 'LIC-123');
    assert.equal(r.businessInfo.yearsInBusiness, 5);
    assert.equal(r.businessInfo.gstNumber, undefined); // not collected by the UI
    assert.equal(r.businessInfo.city, 'New York'); // from the first service area (the form has no address)
    assert.equal(r.businessInfo.state, 'NY');
    assert.equal(r.serviceableAreas.length, 2);
    assert.equal(r.categories.length, 2);
    assert.equal(r.status, 'pending');
    assert.ok(r.submittedAt);

    const vendors = (await call('GET', '/admin/vendors?status=pending', undefined, adminToken)).json();
    assert.equal(vendors[0].name, 'Vee Vendor'); // Vendors screen fields
    assert.equal(vendors[0].businessName, 'Sparkle Co');
    assert.equal(vendors[0].status, 'pending');
    assert.equal((await call('GET', '/admin/vendors?status=active', undefined, adminToken)).json().length, 0);
  });

  it('reject needs a reason and the vendor sees it on login; approve unlocks login', async () => {
    const rejectedEmail = `rej${stamp}@example.com`;
    const other = (await call('POST', '/vendor/register', applyPayload(rejectedEmail))).json().vendorId;
    assert.equal((await call('PATCH', `/admin/vendor-requests/${other}/reject`, {}, adminToken)).statusCode, 400);
    const rej = await call('PATCH', `/admin/vendor-requests/${other}/reject`, { reason: 'Incomplete documentation provided' }, adminToken);
    assert.equal(rej.json().status, 'rejected');
    const login = await call('POST', '/auth/login', { email: rejectedEmail, password, role: 'vendor' });
    assert.equal(login.json().code, 'VENDOR_REJECTED');
    assert.match(login.json().message, /Incomplete documentation/);

    assert.equal((await call('PATCH', `/admin/vendor-requests/${vendorId}/approve`, { commissionRate: 150 }, adminToken)).statusCode, 400);
    const ok = await call('PATCH', `/admin/vendor-requests/${vendorId}/approve`, { commissionRate: 10, notes: 'Verified business license' }, adminToken);
    assert.equal(ok.statusCode, 200, ok.body);
    const detail = (await call('GET', `/admin/vendors/${vendorId}`, undefined, adminToken)).json();
    assert.equal(detail.commissionRate, 10);
    assert.equal(detail.adminNotes, 'Verified business license');
    assert.equal(ok.json().vendorId, vendorId);
    assert.equal((await call('PATCH', `/admin/vendors/${vendorId}/approve`, {}, adminToken)).statusCode, 409);
    const session = await call('POST', '/auth/login', { email: vendorEmail, password, role: 'vendor' });
    assert.equal(session.statusCode, 200);
    vendorToken = session.json().token;
    assert.equal((await call('GET', '/admin/vendors?status=active', undefined, adminToken)).json()[0].status, 'active');
  });

  it('admin "Add New Vendor": approved account with a temporary password', async () => {
    const payload = {
      ownerName: 'Alan Admin-Made', email: `made${stamp}@example.com`, phone: '5559876543', businessName: 'Made Co',
      categoryIds: [homeCat], areaIds: [manhattan], temporaryPassword: 'Temp1234ab',
    };
    assert.equal((await call('POST', '/admin/vendors', { ...payload, categoryIds: [] }, adminToken)).statusCode, 400);
    assert.equal((await call('POST', '/admin/vendors', payload, vendorToken)).statusCode, 403);
    const res = await call('POST', '/admin/vendors', payload, adminToken);
    assert.equal(res.statusCode, 201, res.body);
    assert.equal(res.json().credentials.temporaryPassword, 'Temp1234ab'); // the one the screen generated
    assert.equal(res.json().credentials.email, payload.email);
    assert.equal(res.json().vendor.status, 'active');
    const login = await call('POST', '/auth/login', { email: payload.email, password: 'Temp1234ab', role: 'vendor' });
    assert.equal(login.statusCode, 200);
    assert.equal(login.json().user.mustChangePassword, true);

    // description optional; server generates a password when none is sent
    const auto = await call('POST', '/admin/vendors', { ...payload, email: `auto${stamp}@example.com`, temporaryPassword: undefined }, adminToken);
    assert.equal(auto.statusCode, 201);
    assert.ok(auto.json().credentials.temporaryPassword.length >= 6);
    assert.equal((await call('POST', '/admin/vendors', payload, adminToken)).statusCode, 409);
  });

  it('vendors cannot create services directly; they submit service requests', async () => {
    assert.equal((await call('POST', '/vendor/services', { name: 'x' }, vendorToken)).statusCode, 404);
    const req = {
      categoryId: homeCat, serviceName: 'Carpet Cleaning', description: 'Steam cleaning for all carpet types',
      price: 100, duration: 120, areaIds: [manhattan],
    };
    assert.equal((await call('POST', '/vendor/service-requests', { ...req, serviceName: '' }, vendorToken)).json().message.includes('service name'), true);
    assert.equal((await call('POST', '/vendor/service-requests', { ...req, price: 0 }, vendorToken)).statusCode, 400);
    assert.equal((await call('POST', '/vendor/service-requests', { ...req, areaIds: [] }, vendorToken)).statusCode, 400);
    assert.equal((await call('POST', '/vendor/service-requests', { ...req, areaIds: undefined }, vendorToken)).statusCode, 400);

    // only areas the vendor serves
    const third = (await call('POST', '/admin/areas', { name: 'Queens', city: 'New York', state: 'NY' }, adminToken)).json().id;
    assert.equal((await call('POST', '/vendor/service-requests', { ...req, areaIds: [third] }, vendorToken)).statusCode, 400);

    const created = await call('POST', '/vendor/service-requests', req, vendorToken);
    assert.equal(created.statusCode, 201, created.body);
    requestId = created.json().id;
    assert.equal(created.json().areaCount, 1); // the vendor screens
    assert.equal(created.json().createdAt, created.json().submittedAt);
    assert.equal(created.json().status, 'pending');
    assert.equal(created.json().categoryName, 'Home Cleaning');
    assert.equal(created.json().serviceableAreas[0].name, 'Manhattan');
    assert.equal((await call('GET', '/vendor/service-requests', undefined, vendorToken)).json().length, 1);
    assert.equal((await call('GET', '/services')).json().length, 0); // not live until approved
  });

  it('admin service-requests: approve creates the live service in the chosen areas', async () => {
    const pending = (await call('GET', '/admin/service-requests?status=pending&search=carpet', undefined, adminToken)).json();
    assert.equal(pending.length, 1);
    assert.equal(pending[0].vendorName, 'Sparkle Co');
    const ok = await call('PATCH', `/admin/service-requests/${requestId}/approve`, {}, adminToken);
    assert.equal(ok.statusCode, 200, ok.body);
    assert.equal(ok.json().status, 'approved');
    serviceId = ok.json().serviceId;
    assert.ok(serviceId);
    assert.equal((await call('PATCH', `/admin/service-requests/${requestId}/approve`, {}, adminToken)).statusCode, 409);

    const live = (await call('GET', `/services?areaId=${manhattan}`)).json();
    assert.equal(live.length, 1);
    assert.equal(live[0].name, 'Carpet Cleaning');
    assert.equal((await call('GET', `/services?areaId=${brooklyn}`)).json().length, 0); // only the requested area

    const mine = (await call('GET', '/vendor/services', undefined, vendorToken)).json();
    assert.equal(mine.length, 1);
    assert.equal(mine[0].category, 'Home Cleaning'); // vendor Services screen fields
    assert.equal(mine[0].bookingsCount, 0);
    assert.equal(mine[0].isActive, true);
  });

  it('service switch, and rejected requests can be resubmitted', async () => {
    assert.equal((await call('PATCH', `/vendor/services/${serviceId}/toggle`, {}, vendorToken)).json().isActive, false);
    assert.equal((await call('GET', '/services')).json().length, 0);
    assert.equal((await call('PATCH', `/vendor/services/${serviceId}/toggle`, {}, vendorToken)).json().isActive, true);

    const second = (await call('POST', '/vendor/service-requests', {
      categoryId: carCat, serviceName: 'Premium Detailing', description: 'Interior and exterior', price: 250, duration: 180, areaIds: [manhattan, brooklyn],
    }, vendorToken)).json().id;
    assert.equal((await call('PATCH', `/admin/service-requests/${second}/reject`, {}, adminToken)).statusCode, 400);
    const rej = await call('PATCH', `/admin/service-requests/${second}/reject`, { reason: 'Pricing concerns' }, adminToken);
    assert.equal(rej.json().status, 'rejected');
    assert.equal(rej.json().rejectionReason, 'Pricing concerns');
    assert.equal((await call('POST', `/vendor/service-requests/${requestId}/resubmit`, {}, vendorToken)).statusCode, 409); // approved one
    const again = await call('POST', `/vendor/service-requests/${second}/resubmit`, {}, vendorToken);
    assert.equal(again.json().status, 'pending');
    assert.equal(again.json().rejectionReason, null);
    assert.equal((await call('GET', '/vendor/service-requests?status=pending', undefined, vendorToken)).json().length, 1);
  });

  it('service boys: vendor creates, admin lists with the admin screen field names', async () => {
    const created = await call('POST', '/vendor/service-boys', { name: 'Sam Boy', email: `sam${stamp}@example.com`, phone: '5559990000' }, vendorToken);
    assert.equal(created.statusCode, 201, created.body);
    const login = await call('POST', '/auth/login', { email: `sam${stamp}@example.com`, password: created.json().temporaryPassword, role: 'serviceBoy' });
    assert.equal(login.json().user.mustChangePassword, true);
    const admin = (await call('GET', '/admin/service-boys', undefined, adminToken)).json()[0];
    assert.equal(admin.vendorName, 'Sparkle Co');
    assert.equal(admin.assignedOrders, 0);
    assert.equal(admin.completedOrders, 0);
    const v = (await call('GET', '/vendor/service-boys', undefined, vendorToken)).json()[0];
    assert.equal(v.assignedJobs, 0);
    assert.equal(v.activeJobsCount, 0);
    assert.equal(v.completedJobsCount, 0);
    assert.equal((await call('PUT', `/vendor/service-boys/${created.json().id}`, { status: 'inactive' }, vendorToken)).json().status, 'inactive');
    assert.equal((await call('DELETE', `/vendor/service-boys/${created.json().id}`, undefined, vendorToken)).statusCode, 200);
  });

  it('suspend hides the vendor everywhere; reactivate restores', async () => {
    assert.equal((await call('PATCH', `/admin/vendors/${vendorId}/suspend`, { reason: 'Policy' }, adminToken)).json().status, 'suspended');
    const blocked = await call('POST', '/auth/login', { email: vendorEmail, password, role: 'vendor' });
    assert.equal(blocked.statusCode, 403);
    assert.equal(blocked.json().code, 'VENDOR_SUSPENDED');
    assert.equal(blocked.json().message, 'Your account has been suspended');
    assert.equal((await call('GET', '/services')).json().length, 0);
    assert.equal((await call('PATCH', `/admin/vendors/${vendorId}/reactivate`, {}, adminToken)).json().status, 'active');
    assert.equal((await call('POST', '/auth/login', { email: vendorEmail, password, role: 'vendor' })).statusCode, 200);
    assert.equal((await call('GET', '/services')).json().length, 1);
  });

  it('admin categories and areas CRUD', async () => {
    const c = await call('POST', '/admin/categories', { name: 'Garden Care', icon: 'leaf-outline' }, adminToken);
    assert.equal(c.statusCode, 201);
    assert.equal((await call('POST', '/admin/categories', { name: 'Garden Care' }, adminToken)).statusCode, 409);
    assert.equal((await call('PUT', `/admin/categories/${c.json().id}`, { isActive: false }, adminToken)).json().isActive, false);
    assert.equal((await call('DELETE', `/admin/categories/${c.json().id}`, undefined, adminToken)).statusCode, 200);
    assert.equal((await call('DELETE', `/admin/categories/${homeCat}`, undefined, adminToken)).statusCode, 409);

    const duplicate = await call('POST', '/admin/areas', { name: 'Manhattan', city: 'New York', state: 'NY' }, adminToken);
    assert.equal(duplicate.statusCode, 409);
    assert.equal(duplicate.json().message, 'This location already exists.');
    assert.equal((await call('PATCH', `/admin/areas/${brooklyn}/toggle`, {}, adminToken)).json().isActive, false);

    // safe delete: refused while a vendor serves the area, allowed for an unused one
    assert.equal((await call('DELETE', `/admin/areas/${manhattan}`, undefined, adminToken)).statusCode, 409);
    const spare = (await call('POST', '/admin/areas', { name: 'Spare Zone', city: 'Albany', state: 'NY' }, adminToken)).json().id;
    assert.equal((await call('DELETE', `/admin/areas/${spare}`, undefined, adminToken)).statusCode, 200);
    assert.equal((await call('DELETE', `/admin/areas/${spare}`, undefined, adminToken)).statusCode, 404);
    assert.equal((await call('DELETE', `/admin/areas/${spare}`, undefined, vendorToken)).statusCode, 403);
    assert.equal((await call('DELETE', `/admin/areas/${manhattan}?force=false`, undefined, adminToken)).statusCode, 409);
  });

  it('admin customers and audit trail', async () => {
    const cust = (await call('POST', '/auth/register', { email: `c${stamp}@example.com`, password, name: 'Cust' })).json();
    const users = (await call('GET', '/admin/users', undefined, adminToken)).json();
    assert.equal(users.length, 1);
    assert.equal((await call('PATCH', `/admin/users/${users[0].id}/status`, { status: 'suspended' }, adminToken)).json().status, 'suspended');
    assert.equal((await call('GET', '/me', undefined, cust.token)).statusCode, 401); // suspended customers are locked out
    const other = (await call('POST', '/auth/register', { email: `d${stamp}@example.com`, password, name: 'Other' })).json();
    assert.equal((await call('GET', '/vendor/profile', undefined, other.token)).statusCode, 403); // wrong portal
    assert.equal((await call('GET', '/admin/users', undefined, other.token)).statusCode, 403);
    const audit = await pool.query('SELECT count(*)::int AS n FROM admin_audit_log');
    assert.ok(audit.rows[0].n >= 8);
  });

  it('app aliases: `locationIds` works like `areaIds`; vendor profile has reviewCount and operating hours', async () => {
    const alias = await call('POST', '/vendor/service-requests', {
      categoryId: homeCat, serviceName: 'Alias Service', description: 'Created with locationIds', price: 50, duration: 60, locationIds: [manhattan],
    }, vendorToken);
    assert.equal(alias.statusCode, 201, alias.body);
    assert.equal(alias.json().serviceableAreaIds[0], manhattan);

    const put = await call('PUT', '/vendor/profile', { operatingHours: '8 AM - 8 PM' }, vendorToken);
    assert.equal(put.statusCode, 200, put.body);
    assert.equal(put.json().operatingHours, '8 AM - 8 PM');
    assert.equal(put.json().reviewCount, 0);
    assert.equal(put.json().commissionRate, 10); // agreed when it was approved
    // without a rate of its own the vendor reads the one of the platform, as the admin set it
    await pool.query('UPDATE vendors SET commission_rate = NULL WHERE id = $1', [vendorId]);
    await call('PUT', '/admin/settings', { commissionPct: 12.5 }, adminToken);
    assert.equal((await call('GET', '/vendor/profile', undefined, vendorToken)).json().commissionRate, 12.5);
    await call('PUT', '/admin/settings', { commissionPct: 15 }, adminToken);
    assert.equal((await call('GET', '/vendor/profile', undefined, vendorToken)).json().operatingHours, '8 AM - 8 PM');

    // public vendor list: description, service names, open flag, category / search filters
    const list = (await call('GET', '/vendors')).json();
    assert.ok(list.length >= 1);
    assert.equal(typeof list[0].isOpen, 'boolean');
    assert.ok(Array.isArray(list[0].serviceNames));
    assert.ok((await call('GET', `/vendors?categoryId=${homeCat}`)).json().length >= 1);
    assert.equal((await call('GET', `/vendors?categoryId=${carCat}&q=zzz-nothing`)).json().length, 0);
    const found = (await call('GET', '/vendors?q=sparkle')).json();
    assert.ok(found.length >= 1 && found.every((v: any) => /sparkle/i.test(v.businessName)));
    assert.equal((await call('GET', '/vendors?offset=1000')).json().length, 0); // offset skips rows
  });
});
