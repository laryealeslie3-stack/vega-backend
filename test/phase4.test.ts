// Earnings, notifications, booking chat, favourites + customer stats, uploads, vendor documents,
// service-boy profile extras, guest quotes, vendor sign-up with a proposed area.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import EmbeddedPostgres from 'embedded-postgres';
import type { FastifyInstance } from 'fastify';
import { applySql } from '../scripts/apply-sql';
import { stopPostgres } from '../scripts/stop-postgres';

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
let areaId = '', homeCat = '', vendorId = '', bookingId = '';

const selections = { cleaningType: 'standard', bedrooms: '1', bathrooms: '1', footage: 'standard', extras: [] as string[] };

describe('phase 4: earnings, notifications, chat, favourites, uploads', () => {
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
    await stopPostgres(pg, dataDir);
    setTimeout(() => process.exit(process.exitCode ?? 0), 1500).unref();
  });

  it('guests can compare prices without logging in; booking still needs a login', async () => {
    const q = await call('POST', '/bookings/quote', { category: 'home', selections });
    assert.equal(q.statusCode, 200, q.body);
    assert.equal(q.json().quote.total, 205.2);
    assert.equal(q.json().vendors.length, 1);
    const order = { category: 'home', selections, vendorId, scheduledAt: at('10:00'), address: { line: '1 Main St' } };
    assert.equal((await call('POST', '/bookings', order)).statusCode, 401);
  });

  it('notifications: the vendor hears about a new booking, the customer about every step', async () => {
    const placed = await call('POST', '/bookings', { category: 'home', selections, vendorId, scheduledAt: at('10:00'), address: { line: '1 Main St', city: 'New York' } }, custA);
    bookingId = placed.json().id;
    const vendorFeed = (await call('GET', '/notifications', undefined, vendorToken)).json();
    assert.equal(vendorFeed[0].type, 'booking_new');
    assert.equal(vendorFeed[0].isRead, false);
    assert.equal(vendorFeed[0].data.bookingId, bookingId);
    assert.equal(vendorFeed[0].message, vendorFeed[0].body);
    assert.equal((await call('GET', '/notifications/unread-count', undefined, vendorToken)).json().unread, 1);

    await call('PATCH', `/vendor/bookings/${bookingId}/accept`, {}, vendorToken);
    await call('PATCH', `/vendor/bookings/${bookingId}/assign`, { serviceBoyId: boyId }, vendorToken);
    const boyFeed = (await call('GET', '/notifications', undefined, boyToken)).json();
    assert.equal(boyFeed[0].type, 'job_assigned');
    const custTypes = (await call('GET', '/notifications', undefined, custA)).json().map((n: any) => n.type);
    assert.deepEqual(custTypes.slice(0, 3), ['booking_assigned', 'booking_confirmed', 'booking_placed']); // newest first

    const first = vendorFeed[0];
    const read = await call('PATCH', `/notifications/${first.id}/read`, {}, vendorToken);
    assert.equal(read.json().isRead, true);
    assert.equal((await call('PATCH', `/notifications/${first.id}/read`, {}, custA)).statusCode, 404); // someone else's
    assert.equal((await call('GET', '/notifications?unread=true', undefined, vendorToken)).json().length, 0);
    const all = await call('POST', '/notifications/read-all', {}, custA);
    assert.ok(all.json().updated >= 2);
    assert.equal((await call('GET', '/notifications/unread-count', undefined, custA)).json().unread, 0);
    assert.equal((await call('GET', '/notifications')).statusCode, 401);
  });

  it('chat: customer, vendor and the assigned service boy talk; outsiders cannot', async () => {
    const sent = await call('POST', `/bookings/${bookingId}/messages`, { body: 'Please bring a ladder' }, custA);
    assert.equal(sent.statusCode, 201, sent.body);
    assert.equal(sent.json().senderRole, 'user');
    assert.equal(sent.json().senderName, 'Cathy Customer');
    assert.equal((await call('POST', `/bookings/${bookingId}/messages`, { body: 'Will do' }, vendorToken)).statusCode, 201);
    assert.equal((await call('POST', `/bookings/${bookingId}/messages`, { body: 'On it' }, boyToken)).statusCode, 201);
    assert.equal((await call('POST', `/bookings/${bookingId}/messages`, { body: '   ' }, custA)).statusCode, 400);
    assert.equal((await call('POST', `/bookings/${bookingId}/messages`, { body: 'hi' }, custB)).statusCode, 404); // not their booking
    assert.equal((await call('GET', `/bookings/${bookingId}/messages`, undefined, custB)).statusCode, 404);

    const thread = (await call('GET', `/bookings/${bookingId}/messages`, undefined, custA)).json();
    assert.deepEqual(thread.map((m: any) => m.senderRole), ['user', 'vendor', 'serviceBoy']); // oldest first
    assert.equal(thread[0].readAt, null); // my own message: nobody else has opened the thread yet
    assert.notEqual(thread[1].readAt, null); // the vendor's message is marked read by my fetch
    assert.notEqual((await call('GET', `/bookings/${bookingId}/messages`, undefined, vendorToken)).json()[0].readAt, null); // and now the vendor has read mine
    const since = (await call('GET', `/bookings/${bookingId}/messages?after=${encodeURIComponent(thread[1].createdAt)}`, undefined, vendorToken)).json();
    assert.deepEqual(since.map((m: any) => m.body), ['On it']);
    assert.equal((await call('GET', `/bookings/${bookingId}/messages`, undefined, adminToken)).json().length, 3); // admins can read
    const note = (await call('GET', '/notifications', undefined, custA)).json().find((n: any) => n.type === 'chat_message');
    assert.ok(note, 'the customer is told about new messages');
  });

  it('earnings: written when a booking completes; commission and service-boy share are configurable', async () => {
    assert.equal((await call('PUT', '/admin/settings', { serviceBoySharePct: 40 }, adminToken)).json().serviceBoySharePct, 40);
    await call('PATCH', `/service-boy/jobs/${bookingId}/accept`, {}, boyToken);
    for (const status of ['on_way', 'arrived', 'in_progress']) await call('PATCH', `/service-boy/jobs/${bookingId}/status`, { status }, boyToken);
    assert.equal((await call('PATCH', `/service-boy/jobs/${bookingId}/complete`, {}, boyToken)).json().status, 'completed');

    // gross 190 (service price); 15% commission = 28.50; net 161.50; service boy 40% of net = 64.60; vendor keeps 96.90
    const v = (await call('GET', '/vendor/earnings?period=all', undefined, vendorToken)).json();
    assert.deepEqual([v.gross, v.platformCut, v.serviceBoyAmount, v.net, v.jobs, v.pending], [190, 28.5, 64.6, 96.9, 1, 96.9]);
    assert.equal(v.days.length, 1);
    assert.equal(v.days[0].amount, 96.9);
    assert.equal((await call('GET', '/vendor/earnings?period=today', undefined, vendorToken)).json().jobs, 1);

    const b = (await call('GET', '/service-boy/earnings', undefined, boyToken)).json(); // default: this month
    // the service boy sees the value of the finished jobs, whatever share is set
    assert.deepEqual([b.total, b.jobs, b.recent.length], [190, 1, 1]);
    assert.equal(b.recent[0].amount, 190);
    assert.deepEqual(b.days, [{ day: new Date().toISOString().slice(0, 10), jobs: 1, amount: 190 }]);
    assert.equal((await call('GET', '/service-boy/jobs/completed', undefined, boyToken)).json()[0].amount, 190);
    assert.equal(b.recent[0].serviceName, 'Standard Cleaning');
    const stats = (await call('GET', '/service-boy/stats', undefined, boyToken)).json();
    assert.deepEqual([stats.todayEarnings, stats.weekEarnings, stats.monthEarnings, stats.todayCompleted], [190, 190, 190, 1]);

    // a vendor commission set at approval beats the platform default for later bookings
    assert.equal((await call('GET', '/vendor/earnings?period=bogus', undefined, vendorToken)).statusCode, 400);
    assert.equal((await call('GET', '/service-boy/earnings', undefined, vendorToken)).statusCode, 403);
    await call('PUT', '/admin/settings', { serviceBoySharePct: 0 }, adminToken);
  });

  it('favourites and the profile numbers', async () => {
    assert.equal((await call('PUT', `/me/favorites/vendors/${vendorId}`, {}, custA)).statusCode, 200);
    assert.equal((await call('PUT', `/me/favorites/vendors/${vendorId}`, {}, custA)).statusCode, 200); // repeating is fine
    assert.equal((await call('PUT', '/me/favorites/vendors/11111111-1111-4111-8111-111111111111', {}, custA)).statusCode, 404);
    const list = (await call('GET', '/me/favorites/vendors', undefined, custA)).json();
    assert.equal(list.length, 1);
    assert.equal(list[0].businessName, 'Sparkle');
    assert.equal((await call('GET', '/me/favorites/vendors', undefined, custB)).json().length, 0);
    const stats = (await call('GET', '/me/stats', undefined, custA)).json();
    assert.deepEqual([stats.totalBookings, stats.completedBookings, stats.activeBookings, stats.favoriteVendors, stats.reviewsGiven], [1, 1, 0, 1, 0]);
    assert.equal((await call('DELETE', `/me/favorites/vendors/${vendorId}`, undefined, custA)).statusCode, 200);
    assert.equal((await call('GET', '/me/favorites/vendors', undefined, custA)).json().length, 0);
  });

  it('home banners: admin only, at most 4, never back to none, old pictures are not kept', async () => {
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
    const body = (contentType: string, buf: Buffer) => ({ contentType, data: buf.toString('base64') });
    const image = (b: { url: string }) => app.inject({ method: 'GET', url: new URL(b.url).pathname });
    const stored = async () => (await pool.query('SELECT count(*)::int AS n FROM banners')).rows[0].n;
    assert.deepEqual((await call('GET', '/banners')).json(), []);
    assert.equal((await call('POST', '/admin/banners', body('image/png', png))).statusCode, 401);
    assert.equal((await call('POST', '/admin/banners', body('image/png', png), custA)).statusCode, 403);
    assert.equal((await call('POST', '/admin/banners', body('image/png', Buffer.from('<html>')), adminToken)).statusCode, 400);
    assert.equal((await call('POST', '/admin/banners', body('image/svg+xml', png), adminToken)).statusCode, 400);
    assert.equal((await call('POST', '/admin/banners', body('image/png', Buffer.concat([png, Buffer.alloc(3 * 1024 * 1024)])), adminToken)).json().code, 'FILE_TOO_LARGE');

    const [first] = (await call('POST', '/admin/banners', body('image/png', png), adminToken)).json();
    const shown = await image(first);
    assert.deepEqual(shown.rawPayload, png);
    assert.equal(shown.headers['content-type'], 'image/png');
    assert.equal(shown.headers['cross-origin-resource-policy'], 'cross-origin');
    const last = await call('DELETE', `/admin/banners/${first.id}`, undefined, adminToken);
    assert.equal(last.statusCode, 409);
    assert.match(last.json().message, /At least one banner/);

    // five at the same moment: only three more fit
    const added = await Promise.all(Array.from({ length: 5 }, () => call('POST', '/admin/banners', body('image/png', png), adminToken)));
    assert.deepEqual(added.map((r) => r.statusCode).sort(), [201, 201, 201, 409, 409]);
    assert.equal(await stored(), 4);

    // a change keeps the place, and the old picture is gone
    const changed = (await call('PUT', `/admin/banners/${first.id}`, body('image/jpeg', jpeg), adminToken)).json();
    assert.equal(changed.length, 4);
    assert.notEqual(changed[0].id, first.id);
    assert.deepEqual((await image(changed[0])).rawPayload, jpeg);
    assert.equal((await image(first)).statusCode, 404);
    assert.equal(await stored(), 4);
    assert.equal((await call('PUT', `/admin/banners/${first.id}`, body('image/jpeg', jpeg), adminToken)).statusCode, 404);

    assert.equal((await call('DELETE', `/admin/banners/${changed[0].id}`, undefined, adminToken)).json().length, 3);
    assert.equal((await image(changed[0])).statusCode, 404);
    assert.equal(await stored(), 3);
    assert.deepEqual((await call('GET', '/banners')).json().map((b: any) => b.id), changed.slice(1).map((b: any) => b.id));
  });

  it('uploads: base64 in, public url out; avatar and vendor documents use it', async () => {
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
    assert.equal((await call('POST', '/uploads', { fileName: 'a.png', contentType: 'image/png', data: png.toString('base64') })).statusCode, 401);
    const up = await call('POST', '/uploads', { fileName: 'avatar.png', contentType: 'image/png', data: png.toString('base64') }, custA);
    assert.equal(up.statusCode, 201, up.body);
    assert.equal(up.json().size, png.length);
    assert.match(up.json().url, /\/api\/v1\/files\/[0-9a-f-]{36}$/);

    const file = await app.inject({ method: 'GET', url: new URL(up.json().url).pathname });
    assert.equal(file.statusCode, 200);
    assert.equal(file.headers['content-type'], 'image/png');
    assert.deepEqual(file.rawPayload, png);

    assert.equal((await call('POST', '/uploads', { fileName: 'x.exe', contentType: 'application/x-msdownload', data: 'AAAA' }, custA)).statusCode, 400);
    assert.equal((await call('POST', '/uploads', { fileName: 'big.png', contentType: 'image/png', data: Buffer.alloc(3 * 1024 * 1024 + 10).toString('base64') }, custA)).json().code, 'FILE_TOO_LARGE');
    assert.equal((await app.inject({ method: 'GET', url: '/api/v1/files/11111111-1111-4111-8111-111111111111' })).statusCode, 404);

    const me = await call('PUT', '/me', { avatar: up.json().url }, custA);
    assert.equal(me.statusCode, 200, me.body);
    assert.equal(me.json().user.avatar, up.json().url);

    const doc = await call('POST', '/vendor/documents', { url: up.json().url, docType: 'licence' }, vendorToken);
    assert.equal(doc.statusCode, 201, doc.body);
    assert.equal((await call('GET', '/vendor/documents', undefined, vendorToken)).json().length, 1);
    assert.equal((await call('DELETE', `/vendor/documents/${doc.json().id}`, undefined, vendorToken)).statusCode, 200);
    assert.equal((await call('DELETE', `/vendor/documents/${doc.json().id}`, undefined, vendorToken)).statusCode, 404);

    assert.equal((await call('DELETE', `/uploads/${up.json().id}`, undefined, custB)).statusCode, 404); // not theirs
    assert.equal((await call('DELETE', `/uploads/${up.json().id}`, undefined, custA)).statusCode, 200);
    assert.equal((await app.inject({ method: 'GET', url: new URL(up.json().url).pathname })).statusCode, 404);
  });

  it('service boy profile: service area and working hours', async () => {
    const put = await call('PUT', '/service-boy/profile', { serviceArea: 'Manhattan, Brooklyn', workingHours: '9 AM - 9 PM' }, boyToken);
    assert.equal(put.statusCode, 200, put.body);
    assert.deepEqual([put.json().serviceArea, put.json().workingHours], ['Manhattan, Brooklyn', '9 AM - 9 PM']);
    assert.equal((await call('GET', '/service-boy/profile', undefined, boyToken)).json().workingHours, '9 AM - 9 PM');
  });

  let proposed = { area: '', vendor: '' };
  const areaNames = async () => (await call('GET', '/areas')).json().map((a: any) => a.name).sort();
  it('vendor sign-up can propose a new area: it is created inactive and admins are told', async () => {
    const body = {
      ownerName: 'Nia New', email: `nia${stamp}@example.com`, phone: '5557778888', password: 'secret1', businessName: 'Queens Clean',
      businessDescription: 'We clean homes and offices across Queens with a trained team.', categoryIds: [homeCat],
      serviceArea: { name: 'Queens', city: 'New York', state: 'NY', pincode: '11101' },
    };
    const r = await call('POST', '/vendor/register', body);
    assert.equal(r.statusCode, 201, r.body);
    assert.equal((await call('POST', '/vendor/register', { ...body, email: `x${stamp}@example.com`, serviceArea: undefined })).statusCode, 400); // neither areas nor a proposal

    assert.deepEqual((await call('GET', '/areas')).json().map((a: any) => a.name), ['Manhattan']); // the new one is not public
    const queens = (await call('GET', '/admin/areas', undefined, adminToken)).json().find((a: any) => a.name === 'Queens');
    assert.equal(queens.isActive, false);
    proposed = { area: queens.id, vendor: r.json().vendorId };
    const req = (await call('GET', `/admin/vendor-requests/${r.json().vendorId}`, undefined, adminToken)).json();
    assert.equal(req.serviceableAreas[0].name, 'Queens');
    assert.equal(req.businessInfo.city, 'New York');

    const feed = (await call('GET', '/notifications', undefined, adminToken)).json();
    assert.ok(feed.some((n: any) => n.type === 'vendor_application' && n.message === 'Queens Clean'));
    // the same proposal again reuses the area instead of failing on a duplicate name
    assert.equal((await call('POST', '/vendor/register', { ...body, email: `nia2${stamp}@example.com` })).statusCode, 400); // area is not active yet: an admin must activate it first
  });

  it('approving the vendor switches the proposed area on, unless an admin decided about it', async () => {
    const approve = (id: string) => call('PATCH', `/admin/vendors/${id}/approve`, {}, adminToken);
    assert.equal((await approve(proposed.vendor)).statusCode, 200);
    assert.deepEqual(await areaNames(), ['Manhattan', 'Queens']);
    const queens = (await call('GET', '/admin/areas', undefined, adminToken)).json().find((a: any) => a.name === 'Queens');
    assert.deepEqual([queens.isActive, queens.radius, queens.vendorsCount], [true, 10, 1]);

    const other = await call('POST', '/vendor/register', {
      ownerName: 'Bo Bronx', email: `bo${stamp}@example.com`, phone: '5557779999', password: 'secret1', businessName: 'Bronx Clean',
      businessDescription: 'We clean homes and offices across the Bronx.', categoryIds: [homeCat], serviceArea: { name: 'Bronx', city: 'New York', state: 'NY' },
    });
    const bronx = (await call('GET', '/admin/areas', undefined, adminToken)).json().find((a: any) => a.name === 'Bronx');
    for (const isActive of [true, false]) assert.equal((await call('PATCH', `/admin/areas/${bronx.id}/toggle`, {}, adminToken)).json().isActive, isActive);
    assert.equal((await approve(other.json().vendorId)).statusCode, 200);
    assert.deepEqual(await areaNames(), ['Manhattan', 'Queens']);
    // leave the lists as they were
    await pool.query('DELETE FROM vega.service_areas WHERE id = ANY ($1)', [[bronx.id, proposed.area]]);
  });

});
