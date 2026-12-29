// What Apple and Google ask for: people delete their account themselves, report what is wrong, and block each other.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import EmbeddedPostgres from 'embedded-postgres';
import type { FastifyInstance } from 'fastify';
import { applySql } from '../scripts/apply-sql';
import { stopPostgres } from '../scripts/stop-postgres';

const port = 9000 + Math.floor(Math.random() * 90);
const dataDir = mkdtempSync(path.join(tmpdir(), 'vega-pg14-'));
const pg = new EmbeddedPostgres({ databaseDir: dataDir, user: 'postgres', password: 'postgres', port, persistent: false });
type M = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

describe('delete account, report and block', () => {
  let app: FastifyInstance;
  let pool: typeof import('../src/db/pg').pool;
  const stamp = Date.now().toString(36);
  const password = 'Passw0rd!2026';
  const DALLAS = { latitude: 32.7767, longitude: -96.797 };
  const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  const next = new Date(Date.now() + 2 * 864e5).toISOString().slice(0, 10);
  const selections = { cleaningType: 'standard', bedrooms: '1', bathrooms: '1', footage: 'standard', extras: [] };
  let home: string;
  let areaId: string;
  let admin: string;
  /** Sparkle, with the service boy Sam, and Glow, a second vendor */
  let sparkle: { id: string; token: string; boyId: string; boy: string; boyPassword: string; serviceId: string; email: string; boyEmail: string };
  let glow: typeof sparkle;
  let hour = 9;

  const call = (method: M, url: string, body?: unknown, token?: string) =>
    app.inject({ method, url: `/api/v1${url}`, payload: body as object, headers: token ? { authorization: `Bearer ${token}` } : {} });
  const ok = async (method: M, url: string, body?: unknown, token?: string) => {
    const r = await call(method, url, body, token);
    assert.ok(r.statusCode < 300, `${method} ${url}: ${r.statusCode} ${r.body}`);
    return r.json();
  };
  const refused = async (status: number, text: RegExp, method: M, url: string, body?: unknown, token?: string) => {
    const r = await call(method, url, body, token);
    assert.equal(r.statusCode, status, `${method} ${url}: ${r.statusCode} ${r.body}`);
    assert.match(r.json().error?.message ?? r.json().message, text);
  };
  const login = (email: string, pw = password) => call('POST', '/auth/login', { email, password: pw });
  const register = async (name: string) => {
    const email = `${name.toLowerCase().replace(/\W/g, '')}-${stamp}@example.com`;
    const res = await ok('POST', '/auth/register', { email, password, name, phone: '5550001111' });
    return { token: res.token as string, id: res.user.id as string, email };
  };
  /** Vendors work at 8 times a day; every booking of this file takes its own */
  const book = async (token: string, vendor = sparkle) => {
    const time = ['09:00', '10:00', '11:00', '12:00', '14:00', '15:00', '16:00', '17:00'][hour++ % 8];
    const day = new Date(Date.parse(next) + Math.floor((hour - 1) / 8) * 864e5).toISOString().slice(0, 10);
    return ok('POST', '/bookings', {
      serviceId: vendor.serviceId, category: 'home', selections, vendorId: vendor.id, scheduledAt: `${day}T${time}:00.000Z`, location: DALLAS,
      address: { line: '500 Main St', city: 'Dallas', state: 'TX', pincode: '75201', ...DALLAS }, instructions: 'The key is under the mat',
    }, token);
  };
  const assign = async (id: string, vendor = sparkle) => {
    await ok('PATCH', `/vendor/bookings/${id}/accept`, {}, vendor.token);
    await ok('PATCH', `/vendor/bookings/${id}/assign`, { serviceBoyId: vendor.boyId }, vendor.token);
  };
  const finish = async (id: string, vendor = sparkle) => {
    await assign(id, vendor);
    await ok('PATCH', `/admin/bookings/${id}/complete`, {}, admin);
  };
  const paid = (id: string, vendor = sparkle) => ok('PATCH', `/vendor/bookings/${id}/cash-received`, {}, vendor.token);
  const write = (id: string, body: string, token: string) => ok('POST', `/bookings/${id}/messages`, { body }, token);
  const count = async (sql: string, args: unknown[] = []) => Number((await pool.query(`SELECT count(*) AS n FROM ${sql}`, args)).rows[0].n);
  const userOf = async (id: string) => (await pool.query('SELECT * FROM users WHERE id = $1', [id])).rows[0];
  /** Every place in the whole database where one of these texts is still written */
  const leftovers = async (...texts: string[]) => {
    const { rows: columns } = await pool.query(
      `SELECT c.table_name AS t, c.column_name AS c FROM information_schema.columns c JOIN information_schema.tables x USING (table_schema, table_name)
        WHERE c.table_schema = 'vega' AND x.table_type = 'BASE TABLE' AND c.data_type IN ('text', 'character varying', 'json', 'jsonb', 'ARRAY')`,
    );
    assert.ok(columns.length > 100);
    const found: string[] = [];
    for (const { t, c } of columns) {
      const { rows: hits } = await pool.query(`SELECT "${c}"::text AS v FROM "${t}" WHERE "${c}"::text ILIKE ANY ($1)`, [texts.map((x) => `%${x}%`)]);
      found.push(...hits.map((h: { v: string }) => `${t}.${c}: ${h.v.slice(0, 120)}`));
    }
    return found;
  };
  const titles = async (token: string) => (await ok('GET', '/notifications', undefined, token)).map((n: any) => n.title);

  const addVendor = async (businessName: string, boyName: string) => {
    const key = businessName.toLowerCase();
    const email = `${key}-${stamp}@example.com`;
    const boyEmail = `${key}-boy-${stamp}@example.com`;
    const id = (await ok('POST', '/admin/vendors', {
      ownerName: `Olga ${businessName}`, email, phone: '5551234567', businessName, categoryIds: [home], areaIds: [areaId], temporaryPassword: 'Temp1234ab',
    }, admin)).vendor.id;
    const token = (await login(email, 'Temp1234ab')).json().token;
    const added = await ok('POST', '/vendor/service-boys', { name: boyName, email: boyEmail, phone: '5559990001' }, token);
    const boy = (await login(boyEmail, added.temporaryPassword)).json().token;
    await ok('PATCH', '/service-boy/status', { isOnline: true }, boy);
    const request = await ok('POST', '/vendor/service-requests', { categoryId: home, serviceName: `${businessName} House`, description: 'd', price: 100, duration: 60, areaIds: [areaId] }, token);
    const { serviceId } = await ok('PATCH', `/admin/service-requests/${request.id}/approve`, {}, admin);
    return { id, token, boyId: added.id, boy, boyPassword: added.temporaryPassword, serviceId, email, boyEmail };
  };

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
    admin = (await login(`admin${stamp}@example.com`)).json().token;
    home = (await call('GET', '/categories')).json().find((x: any) => x.key === 'home').id;
    areaId = (await ok('POST', '/admin/areas', { name: 'Downtown', city: 'Dallas', state: 'TX', coordinates: { lat: DALLAS.latitude, lng: DALLAS.longitude }, radius: 25 }, admin)).id;
    sparkle = await addVendor('Sparkle', 'Sam Boy');
    glow = await addVendor('Glow', 'Gil Boy');
  });
  after(async () => {
    await app?.close();
    await pool?.end();
    await stopPostgres(pg, dataDir);
    setTimeout(() => process.exit(process.exitCode ?? 0), 1500).unref();
  });

  it('a customer: open and unpaid bookings first, then nothing personal is left', async () => {
    const cathy = await register('Cathy Customer');
    await pool.query("UPDATE users SET phone = '5557778888' WHERE id = $1", [cathy.id]);
    await ok('POST', '/me/addresses', { label: 'Home', address: '500 Main St', city: 'Dallas', state: 'TX', pincode: '75201' }, cathy.token);
    const done = await book(cathy.token);
    await write(done.id, 'My door code is 1234', cathy.token);
    await write(done.id, 'Thank you', sparkle.token);

    await refused(401, /./, 'POST', '/me/delete', { password });
    await refused(400, /password is not correct/, 'POST', '/me/delete', { password: 'wrong' }, cathy.token);
    await refused(400, /password is not correct/, 'POST', '/me/delete', {}, cathy.token);
    await refused(409, /You still have an open booking\. Please finish or cancel it/, 'POST', '/me/delete', { password }, cathy.token);
    await finish(done.id);
    await refused(409, new RegExp(`Booking ${done.code} is not paid yet`), 'POST', '/me/delete', { password }, cathy.token);
    await paid(done.id);
    await ok('POST', `/bookings/${done.id}/review`, { rating: 5, comment: 'Cathy was happy' }, cathy.token);
    const cancelled = await book(cathy.token);
    await ok('PATCH', `/bookings/${cancelled.id}/cancel`, { reason: 'I am in hospital' }, cathy.token);
    assert.equal((await titles(sparkle.token)).includes('New message from Cathy Customer'), true);

    assert.deepEqual(await ok('POST', '/me/delete', { password }, cathy.token), { message: 'Your account was deleted' });

    assert.deepEqual(await leftovers('Cathy', '5557778888', '500 Main St', 'under the mat', 'door code', 'hospital'), []);
    // the session, the login and a second try are over at once
    await refused(401, /./, 'GET', '/me', undefined, cathy.token);
    assert.equal((await login(cathy.email)).statusCode, 401);
    const u = await userOf(cathy.id);
    assert.deepEqual([u.name, u.phone, u.password_hash, u.last_latitude, u.status], ['Deleted account', null, null, null, 'inactive']);
    assert.match(u.email, /^deleted-.*\.invalid$/);
    for (const table of ['addresses', 'notifications', 'device_tokens', 'refresh_tokens']) assert.equal(await count(`${table} WHERE user_id = $1`, [cathy.id]), 0, table);
    assert.equal(await count('messages m JOIN conversations c ON c.id = m.conversation_id WHERE c.booking_id = $1', [done.id]), 0);
    assert.equal((await titles(sparkle.token)).some((t: string) => t.includes('Cathy')), false);

    // the vendor keeps the booking and the money, without the person
    const b = await ok('GET', `/vendor/bookings/${done.id}`, undefined, sparkle.token);
    assert.deepEqual([b.customerName, b.customerPhone, b.customerEmail, b.instructions ?? null], ['Deleted account', null, null, null]);
    assert.equal(b.address, 'Address deleted, Dallas, TX 75201');
    assert.deepEqual([b.status, b.paymentStatus, b.totalAmount], ['completed', 'paid', done.totalAmount]);
    const row = (await pool.query('SELECT * FROM bookings WHERE id = $1', [cancelled.id])).rows[0];
    assert.deepEqual([row.cancel_reason, row.latitude], [null, null]);
    assert.equal(await count("booking_events WHERE note ILIKE '%hospital%'"), 0);
    const [review] = await ok('GET', `/vendors/${sparkle.id}/reviews`);
    assert.deepEqual([review.customerName, review.rating, review.comment], ['Former customer', 5, null]);

    // the admin does not see the person any more, and cannot bring the account back
    assert.equal((await ok('GET', '/admin/users', undefined, admin)).some((x: any) => x.id === cathy.id), false);
    await assert.rejects(pool.query("UPDATE users SET status = 'active' WHERE id = $1", [cathy.id]), /deleted by its owner/);
    // the same address can be used for a new account
    assert.equal((await call('POST', '/auth/register', { email: cathy.email, password, name: 'Cathy Again', phone: '5550001111' })).statusCode, 201);
  });

  it('a service boy: jobs first; the vendor hears about it', async () => {
    const dan = await register('Dan Customer');
    const b = await book(dan.token, glow);
    await assign(b.id, glow);
    await refused(409, /You still have a job to do\. Please finish it, or ask your vendor/, 'POST', '/me/delete', { password: glow.boyPassword }, glow.boy);
    await ok('PATCH', `/admin/bookings/${b.id}/complete`, {}, admin);
    await paid(b.id, glow);
    await ok('POST', '/me/delete', { password: glow.boyPassword }, glow.boy);

    assert.equal((await titles(glow.token)).includes('Gil Boy deleted their account and left your team'), true);
    assert.deepEqual((await leftovers('Gil Boy', `glow-boy-${stamp}`)).filter((x) => !x.includes('left your team')), []);
    assert.deepEqual(await ok('GET', '/vendor/service-boys', undefined, glow.token), []);
    assert.equal((await ok('GET', '/vendor/dashboard', undefined, glow.token)).totalServiceBoys, 0);
    assert.equal((await ok('GET', `/vendor/bookings/${b.id}`, undefined, glow.token)).serviceBoyName, 'Deleted account');
    const added = await ok('POST', '/vendor/service-boys', { name: 'Gia Girl', email: `gia-${stamp}@example.com`, phone: '5559990002' }, glow.token);
    glow = { ...glow, boyId: added.id, boyEmail: `gia-${stamp}@example.com`, boy: (await login(`gia-${stamp}@example.com`, added.temporaryPassword)).json().token };
    await ok('PATCH', '/service-boy/status', { isOnline: true }, glow.boy);
  });

  it('a report reaches the admins, and the answer the person who wrote it', async () => {
    const eve = await register('Eve Customer');
    const fay = await register('Fay Customer');
    const b = await book(eve.token);
    await finish(b.id);
    await paid(b.id);
    await ok('POST', `/bookings/${b.id}/review`, { rating: 1, comment: 'What a bunch of idiots' }, eve.token);

    const report = { bookingId: b.id, reason: 'Rude or offensive messages', details: 'They shouted at me' };
    await refused(401, /./, 'POST', '/reports', report);
    await refused(404, /not found/i, 'POST', '/reports', report, fay.token); // not their booking
    for (const bad of [{ reason: 'x' }, { ...report, reviewId: b.id }, { bookingId: b.id }, { ...report, reason: ' ' }]) {
      assert.equal((await call('POST', '/reports', bad, eve.token)).statusCode, 400, JSON.stringify(bad));
    }
    assert.equal((await call('POST', '/reports', report, eve.token)).statusCode, 201);
    await refused(409, /already reported/, 'POST', '/reports', report, eve.token);
    assert.equal((await titles(admin)).includes('New report: Rude or offensive messages'), true);

    // the vendor reports the review of the customer
    const [review] = await ok('GET', `/vendors/${sparkle.id}/reviews`);
    await refused(400, /your own review/, 'POST', '/reports', { reviewId: review.id, reason: 'Spam' }, eve.token);
    await ok('POST', '/reports', { reviewId: review.id, reason: 'Rude or offensive words' }, sparkle.token);

    for (const token of [eve.token, sparkle.token, sparkle.boy]) assert.equal((await call('GET', '/admin/reports', undefined, token)).statusCode, 403);
    const open = await ok('GET', '/admin/reports?status=open', undefined, admin);
    assert.deepEqual(open.map((r: any) => [r.reporterName, r.againstName, r.againstRole, r.reason, r.details, r.bookingCode, r.reviewText]), [
      ['Eve Customer', 'Sparkle', 'vendor', 'Rude or offensive messages', 'They shouted at me', b.code, null],
      ['Olga Sparkle', 'Eve Customer', 'user', 'Rude or offensive words', null, b.code, 'What a bunch of idiots'],
    ]);
    const closed = await ok('PATCH', `/admin/reports/${open[1].id}/close`, { answer: 'We removed the text', removeReview: true }, admin);
    assert.deepEqual([closed.status, closed.answer, closed.reviewText, closed.reviewRating], ['closed', 'We removed the text', null, 1]);
    await refused(409, /already closed/, 'PATCH', `/admin/reports/${open[1].id}/close`, {}, admin);
    assert.equal((await titles(sparkle.token)).includes('We looked at your report'), true);

    // while a report is open its messages stay, also when the account is deleted
    await write(b.id, 'You will pay for this', eve.token);
    await ok('POST', '/me/delete', { password }, eve.token);
    const texts = () => count('messages m JOIN conversations c ON c.id = m.conversation_id WHERE c.booking_id = $1', [b.id]);
    assert.equal(await texts(), 1);
    await ok('PATCH', `/admin/reports/${open[0].id}/close`, {}, admin);
    assert.equal(await texts(), 0);
    assert.deepEqual(await ok('GET', '/admin/reports?status=open', undefined, admin), []);
  });

  it('blocking closes the chat for both sides and stops new bookings between the two', async () => {
    const gus = await register('Gus Customer');
    const hal = await register('Hal Customer');
    const b = await book(gus.token);
    await assign(b.id);
    const state = (token: string) => ok('GET', `/bookings/${b.id}/block`, undefined, token);
    const set = (blocked: boolean, token: string) => ok('PUT', `/bookings/${b.id}/block`, { blocked }, token);
    const vendorsFor = async (token?: string) => (await ok('POST', '/bookings/quote', { category: 'home', selections, location: DALLAS }, token)).vendors.map((v: any) => v.businessName).sort();

    await refused(404, /not found/i, 'GET', `/bookings/${b.id}/block`, undefined, hal.token);
    await refused(403, /Admins suspend/, 'PUT', `/bookings/${b.id}/block`, { blocked: true }, admin);
    assert.deepEqual(await state(gus.token), { isBlocked: false, byMe: false });
    assert.deepEqual(await vendorsFor(gus.token), ['Glow', 'Sparkle']);

    assert.deepEqual(await set(true, gus.token), { isBlocked: true, byMe: true });
    assert.deepEqual(await set(true, gus.token), { isBlocked: true, byMe: true }); // twice is fine
    for (const token of [sparkle.token, sparkle.boy]) {
      assert.deepEqual(await state(token), { isBlocked: true, byMe: false });
      await refused(403, /switched off/, 'POST', `/bookings/${b.id}/messages`, { body: 'Hello?' }, token);
    }
    await refused(403, /switched off/, 'POST', `/bookings/${b.id}/messages`, { body: 'Hello?' }, gus.token);
    await write(b.id, 'Vega here, we look into it', admin);
    assert.equal((await titles(admin)).filter((t: string) => t === 'A customer blocked the vendor').length, 1);
    assert.deepEqual(await vendorsFor(gus.token), ['Glow']);
    assert.deepEqual(await vendorsFor(), ['Glow', 'Sparkle']); // guests and others see everybody
    assert.deepEqual(await vendorsFor('not-a-token'), ['Glow', 'Sparkle']);
    assert.deepEqual((await ok('POST', '/bookings/quote', { serviceId: sparkle.serviceId, category: 'home', selections, location: DALLAS }, gus.token)).vendors, []);
    const again = await call('POST', '/bookings', { serviceId: sparkle.serviceId, category: 'home', selections, vendorId: sparkle.id, scheduledAt: `${new Date(Date.parse(next) + 10 * 864e5).toISOString().slice(0, 10)}T09:00:00.000Z`, location: DALLAS, address: { line: '1 A St', city: 'Dallas', state: 'TX' } }, gus.token);
    assert.equal(again.statusCode, 409, again.body);

    // only the person who blocked can take it back
    assert.deepEqual(await set(false, sparkle.token), { isBlocked: true, byMe: false });
    assert.deepEqual(await set(false, gus.token), { isBlocked: false, byMe: false });
    await write(b.id, 'Hello again', sparkle.token);
    assert.deepEqual(await vendorsFor(gus.token), ['Glow', 'Sparkle']);

    // a service boy blocks the customer: the chat is closed, new bookings with the vendor are not
    assert.deepEqual(await set(true, sparkle.boy), { isBlocked: true, byMe: true });
    await refused(403, /switched off/, 'POST', `/bookings/${b.id}/messages`, { body: 'Hi' }, gus.token);
    assert.deepEqual(await vendorsFor(gus.token), ['Glow', 'Sparkle']);
    await set(false, sparkle.boy);
    // the open booking goes on as before
    await ok('PATCH', `/admin/bookings/${b.id}/complete`, {}, admin);
    await paid(b.id);
    // somebody who blocked and was written to leaves nothing behind either
    await set(true, gus.token);
    await ok('POST', '/me/delete', { password }, gus.token);
    assert.deepEqual(await leftovers('Gus Customer', gus.email), []);
    assert.equal(await count('user_blocks'), 0);
  });

  it('words on the list of the admin are hidden in messages and reviews', async () => {
    const ivy = await register('Ivy Customer');
    const b = await book(ivy.token);
    assert.equal((await write(b.id, 'What a SHIT day, but a nice class and Scunthorpe', ivy.token)).body, 'What a **** day, but a nice class and Scunthorpe');
    assert.equal((await ok('PUT', '/admin/settings', { hiddenWords: ['rat face', 'c++'] }, admin)).hiddenWords.length, 2);
    assert.equal((await write(b.id, 'You Rat Face, shit happens', ivy.token)).body, 'You ********, shit happens');
    await finish(b.id);
    await paid(b.id);
    await ok('POST', `/bookings/${b.id}/review`, { rating: 2, comment: 'rat face' }, ivy.token);
    assert.equal((await ok('GET', `/vendors/${sparkle.id}/reviews`)).find((r: any) => r.bookingId === b.id || r.comment?.includes('*')).comment, '********');
    assert.deepEqual((await ok('PUT', '/admin/settings', { hiddenWords: [] }, admin)).hiddenWords, []);
    assert.equal((await call('PUT', '/admin/settings', { hiddenWords: ['a'] }, admin)).statusCode, 400);
  });

  it('a vendor: bookings first; then the business, its services, files and team are gone and the admin settles the money', async () => {
    const jay = await register('Jay Customer');
    const b = await book(jay.token, glow);
    const pw = 'Temp1234ab';
    await refused(409, /You still have an open booking/, 'POST', '/me/delete', { password: pw }, glow.token);
    await assign(b.id, glow);
    await ok('PATCH', `/admin/bookings/${b.id}/complete`, {}, admin);
    const file = await ok('POST', '/uploads', { fileName: 'logo.png', contentType: 'image/png', data: PNG }, glow.token);
    assert.equal((await app.inject({ method: 'GET', url: new URL(file.url).pathname })).statusCode, 200);

    await ok('POST', '/me/delete', { password: pw }, glow.token);
    assert.equal((await login(glow.email, pw)).statusCode, 401);
    // only the admins still have the contact details, to settle the money
    assert.deepEqual((await leftovers('Olga Glow', glow.email, 'Gia Girl', glow.boyEmail)).filter((x) => !x.startsWith('notifications.body: Olga Glow · ')), []);
    await refused(401, /./, 'GET', '/service-boy/stats', undefined, glow.boy);
    assert.equal(await count('users WHERE deleted_at IS NULL AND email IN ($1, $2)', [glow.email, glow.boyEmail]), 0);
    assert.equal((await app.inject({ method: 'GET', url: new URL(file.url).pathname })).statusCode, 404);

    const services = await ok('GET', `/services?latitude=${DALLAS.latitude}&longitude=${DALLAS.longitude}`);
    assert.equal(services.some((s: any) => s.vendorId === glow.id), false);
    assert.equal((await call('GET', `/vendors/${glow.id}`)).statusCode, 404);
    assert.deepEqual((await ok('POST', '/bookings/quote', { category: 'home', selections, location: DALLAS })).vendors.map((v: any) => v.businessName), ['Sparkle']);
    assert.equal((await ok('GET', '/admin/vendors', undefined, admin)).some((v: any) => v.id === glow.id), false);
    // the customer still sees who came, and pays the open booking
    const mine = await ok('GET', `/bookings/${b.id}`, undefined, jay.token);
    assert.deepEqual([mine.vendorName, mine.status, mine.paymentStatus], ['Glow', 'completed', 'pending']);
    // the admin gets the contact details, because there is still money to settle
    const note = (await ok('GET', '/notifications', undefined, admin)).find((n: any) => n.type === 'payment_vendor_left');
    assert.match(note.title, /^Glow deleted its account\. .*\$\d/);
    assert.match(note.body, new RegExp(`Olga Glow.*${glow.email}.*5551234567`));
    assert.equal((await ok('GET', '/admin/vendor-balances', undefined, admin)).some((v: any) => v.vendorId === glow.id || v.id === glow.id), true);
  });

  it('an admin account cannot be deleted in the app', async () => {
    await refused(403, /admin account cannot be deleted/, 'POST', '/me/delete', { password }, admin);
  });
});
