// Integration test. Starts a throwaway embedded PostgreSQL, applies db/tables + db/procedures,
// then exercises the HTTP API end to end.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import EmbeddedPostgres from 'embedded-postgres';
import type { FastifyInstance } from 'fastify';
import { applySql } from '../scripts/apply-sql';

const port = 5600 + Math.floor(Math.random() * 300);
const dataDir = mkdtempSync(path.join(tmpdir(), 'vega-pg-'));
const pg = new EmbeddedPostgres({ databaseDir: dataDir, user: 'postgres', password: 'postgres', port, persistent: false });

let app: FastifyInstance;
let pool: typeof import('../src/db/pg').pool;
const email = `t${Date.now()}@example.com`;
const password = 'Password123!';

const call = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown, token?: string) =>
  app.inject({
    method,
    url: `/api/v1${url}`,
    payload: payload as object,
    headers: token ? { authorization: `Bearer ${token}` } : undefined,
  });

describe('auth (stored procedures)', () => {
  before(async () => {
    await pg.initialise();
    await pg.start();
    await pg.createDatabase('vega');
    const url = `postgresql://postgres:postgres@localhost:${port}/vega`;
    await applySql(url);
    await applySql(url);
    await applySql(url); // second run must skip everything already applied

    process.env.NODE_ENV = 'test';
    process.env.DATABASE_URL = url;
    process.env.JWT_ACCESS_SECRET = 'test-secret-test-secret-test-secret-12';
    process.env.GOOGLE_CLIENT_IDS = '';
    const { buildApp } = await import('../src/app');
    ({ pool } = await import('../src/db/pg'));
    app = await buildApp();
  });
  after(async () => {
    await app?.close();
    await pool?.end();
    await Promise.race([pg.stop(), new Promise((resolve) => setTimeout(resolve, 20000))]); // never let a slow shutdown hang the suite
    try {
      rmSync(dataDir, { recursive: true, force: true, maxRetries: 3 });
    } catch {
      /* temp folder is cleaned by the OS later */
    }
    // a slow Postgres shutdown must not keep the test process alive
    setTimeout(() => process.exit(process.exitCode ?? 0), 1500).unref();
  });

  let session: { token: string; refreshToken: string; user: { role: string; email: string; phone: string } };

  it('registers a customer and returns { user, token, refreshToken }', async () => {
    const res = await call('POST', '/auth/register', { email, password, name: 'Test User', phone: '9999999999' });
    assert.equal(res.statusCode, 201);
    session = res.json();
    assert.equal(session.user.role, 'user');
    assert.ok(session.token && session.refreshToken);
  });

  it('rejects duplicate registration (case-insensitive)', async () => {
    const res = await call('POST', '/auth/register', { email: email.toUpperCase(), password, name: 'Dup' });
    assert.equal(res.statusCode, 409);
    assert.equal(res.json().code, 'EMAIL_TAKEN');
  });

  it('logs in with the right role and rejects the wrong one', async () => {
    assert.equal((await call('POST', '/auth/login', { email, password, role: 'user' })).statusCode, 200);
    const wrongRole = await call('POST', '/auth/login', { email, password, role: 'vendor' });
    assert.equal(wrongRole.statusCode, 403);
    assert.equal(wrongRole.json().code, 'ROLE_MISMATCH');
    assert.equal((await call('POST', '/auth/login', { email, password: 'nope-nope', role: 'user' })).statusCode, 401);
  });

  it('protects /me, returns and updates the profile', async () => {
    assert.equal((await call('GET', '/me')).statusCode, 401);
    const res = await call('GET', '/me', undefined, session.token);
    assert.equal(res.statusCode, 200);
    assert.equal(res.json().user.email, email);
    const upd = await call('PUT', '/me', { name: 'Renamed' }, session.token);
    assert.equal(upd.json().user.name, 'Renamed');
    assert.equal(upd.json().user.phone, '9999999999'); // untouched fields are kept
    const prefs = await call('PUT', '/me/preferences', { sms: false }, session.token);
    assert.equal(prefs.json().preferences.sms, false);
    assert.equal(prefs.json().preferences.push, true);
  });

  it('rotates refresh tokens and detects reuse', async () => {
    const first = await call('POST', '/auth/refresh', { refreshToken: session.refreshToken });
    assert.equal(first.statusCode, 200);
    const next = first.json();
    const reuse = await call('POST', '/auth/refresh', { refreshToken: session.refreshToken });
    assert.equal(reuse.statusCode, 401);
    // reuse revokes the whole family, including the newest token
    assert.equal((await call('POST', '/auth/refresh', { refreshToken: next.refreshToken })).statusCode, 401);
  });

  it('logout revokes the session', async () => {
    const login = (await call('POST', '/auth/login', { email, password, role: 'user' })).json();
    assert.equal((await call('POST', '/auth/logout', { refreshToken: login.refreshToken })).statusCode, 200);
    assert.equal((await call('POST', '/auth/refresh', { refreshToken: login.refreshToken })).statusCode, 401);
  });

  it('google login is rejected when not configured', async () => {
    const res = await call('POST', '/auth/google', { idToken: 'not-a-real-google-token' });
    assert.equal(res.statusCode, 503);
  });

  it('forgot/reset password flow', async () => {
    assert.equal((await call('POST', '/auth/forgot-password', { email })).statusCode, 200);
    assert.equal((await call('POST', '/auth/forgot-password', { email: 'nobody@example.com' })).statusCode, 200);
    const rows = await pool.query('SELECT count(*)::int AS n FROM password_resets');
    assert.equal(rows.rows[0].n, 1); // only the real user got a token
    assert.equal((await call('POST', '/auth/reset-password', { token: 'invalid-token-value', password: 'NewPassword1!' })).statusCode, 400);
  });

  it('change password revokes sessions and the new password works', async () => {
    const login = (await call('POST', '/auth/login', { email, password, role: 'user' })).json();
    const bad = await call('POST', '/auth/change-password', { currentPassword: 'wrong-one', newPassword: 'Another1234!' }, login.token);
    assert.equal(bad.statusCode, 401);
    const ok = await call('POST', '/auth/change-password', { currentPassword: password, newPassword: 'Another1234!' }, login.token);
    assert.equal(ok.statusCode, 200);
    assert.equal((await call('POST', '/auth/refresh', { refreshToken: login.refreshToken })).statusCode, 401);
    assert.equal((await call('POST', '/auth/login', { email, password: 'Another1234!', role: 'user' })).statusCode, 200);
  });

  it('device tokens upsert', async () => {
    const login = (await call('POST', '/auth/login', { email, password: 'Another1234!', role: 'user' })).json();
    const res = await call('POST', '/me/device-tokens', { token: 'ExponentPushToken[abcdefghij]', platform: 'android' }, login.token);
    assert.equal(res.statusCode, 200);
  });

  it('matches the login/register screens: no role on login, 8-char sign-up password, JSON bodies only', async () => {
    // login screen sends only email + password; the response tells the app which portal to open
    const noRole = await call('POST', '/auth/login', { email, password: 'Another1234!' });
    assert.equal(noRole.statusCode, 200);
    assert.equal(noRole.json().user.role, 'user');
    // register.tsx sends name + email + password (no phone); the server requires 8+ characters
    const short = await call('POST', '/auth/register', { email: `s${Date.now()}@example.com`, password: 'abcd', name: 'Shorty' });
    assert.equal(short.statusCode, 400);
    assert.match(short.json().message, /at least 8 characters/);
    const eight = await call('POST', '/auth/register', { email: `f${Date.now()}@example.com`, password: 'abcd1234', name: 'Eight' });
    assert.equal(eight.statusCode, 201);
    // the app calls response.json() on every response, so nothing may reply with an empty body
    const res = await call('POST', '/me/device-tokens', { token: 'ExponentPushToken[zzzzzzzzzz]' }, noRole.json().token);
    assert.ok(res.body.length > 0);
    assert.equal(res.json().message, 'Device registered');
  });

  it('every Vega object lives in the vega schema and nothing is left in public', async () => {
    const count = async (sql: string) => (await pool.query(sql)).rows[0].n as number;
    assert.equal(await count("SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema = 'public'"), 0);
    assert.equal(await count("SELECT count(*)::int AS n FROM information_schema.sequences WHERE sequence_schema = 'public'"), 0);
    assert.equal(await count("SELECT count(*)::int AS n FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.proname LIKE 'fn\\_%'"), 0);
    assert.equal(await count("SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema = 'vega' AND table_name IN ('users', 'bookings', 'schema_migrations')"), 3);
    assert.equal(await count("SELECT count(*)::int AS n FROM information_schema.sequences WHERE sequence_schema = 'vega' AND sequence_name = 'booking_code_seq'"), 1);
    assert.ok((await count("SELECT count(*)::int AS n FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'vega' AND p.proname LIKE 'fn\\_%'")) > 90);
    // the API's connections select the schema themselves
    assert.match((await pool.query('SHOW search_path')).rows[0].search_path, /^vega/);
  });

  it('validates input', async () => {
    const res = await call('POST', '/auth/register', { email: 'bad', password: 'x', name: '' });
    assert.equal(res.statusCode, 400);
    assert.equal(res.json().code, 'VALIDATION_ERROR');
  });
});
