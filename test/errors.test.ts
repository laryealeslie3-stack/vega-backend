// Database problems must be reported clearly (not as a mysterious bare 500).
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import EmbeddedPostgres from 'embedded-postgres';
import type { FastifyInstance } from 'fastify';

const port = 8100 + Math.floor(Math.random() * 90);
const dataDir = mkdtempSync(path.join(tmpdir(), 'vega-pg7-'));
const pg = new EmbeddedPostgres({ databaseDir: dataDir, user: 'postgres', password: 'postgres', port, persistent: false });

let app: FastifyInstance;
let pool: typeof import('../src/db/pg').pool;
const register = { name: 'Cathy', email: 'c@example.com', password: 'Password123!' };

describe('database problems are reported clearly', () => {
  before(async () => {
    await pg.initialise();
    await pg.start();
    await pg.createDatabase('vega'); // an EMPTY database: no migrations applied
    process.env.NODE_ENV = 'test';
    process.env.JWT_ACCESS_SECRET = 'test-secret-test-secret-test-secret-12';
  });
  after(async () => {
    await app?.close();
    await pool?.end().catch(() => undefined);
    await Promise.race([pg.stop().catch(() => undefined), new Promise((resolve) => setTimeout(resolve, 20000))]);
    try {
      rmSync(dataDir, { recursive: true, force: true, maxRetries: 3 });
    } catch {
      /* temp folder is cleaned by the OS later */
    }
    setTimeout(() => process.exit(process.exitCode ?? 0), 1500).unref();
  });

  it('migrations not applied: register fails with a helpful message in development', async () => {
    process.env.DATABASE_URL = `postgresql://postgres:postgres@localhost:${port}/vega`;
    const { buildApp } = await import('../src/app');
    pool = (await import('../src/db/pg')).pool;
    app = await buildApp();
    const res = await app.inject({ method: 'POST', url: '/api/v1/auth/register', payload: register });
    assert.equal(res.statusCode, 500);
    assert.equal(res.json().code, 'INTERNAL_ERROR');
    assert.match(res.json().detail, /npm run db:apply/); // tells the developer what to do
    assert.equal(res.json().message, 'Internal server error'); // the user-facing message stays generic
  });

  it('wrong password or unknown database: 503 DATABASE_UNAVAILABLE', async () => {
    const { Pool } = await import('pg');
    // point the app's pool at a database that rejects the login
    const bad = new Pool({ connectionString: `postgresql://postgres:wrong@localhost:${port}/vega` });
    const original = pool.query.bind(pool);
    (pool as any).query = (...args: any[]) => bad.query.apply(bad, args as any);
    try {
      const health = await app.inject({ method: 'GET', url: '/health' });
      assert.equal(health.statusCode, 503);
      assert.equal(health.json().code, 'DATABASE_UNAVAILABLE');
      assert.match(health.json().detail, /DATABASE_URL/);
    } finally {
      (pool as any).query = original;
      await bad.end();
    }
  });

  it('the documented error body includes the development-only detail field', async () => {
    const doc = (await app.inject({ method: 'GET', url: '/docs/json' })).json();
    const schema = doc.paths['/api/v1/auth/register'].post.responses['429'].content['application/json'].schema;
    assert.ok(schema.properties.detail);
  });
});
