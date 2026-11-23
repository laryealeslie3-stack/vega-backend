// Swagger / OpenAPI checks. No database needed (the docs are generated from the route schemas).
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { FastifyInstance } from 'fastify';

let app: FastifyInstance;

describe('swagger docs', () => {
  before(async () => {
    process.env.NODE_ENV = 'test';
    process.env.DATABASE_URL = 'postgresql://postgres:postgres@localhost:1/none';
    process.env.JWT_ACCESS_SECRET = 'test-secret-test-secret-test-secret-12';
    process.env.DOCS_ENABLED = 'true';
    const { buildApp } = await import('../src/app');
    app = await buildApp();
    await app.ready();
  });
  after(async () => {
    await app.close();
    const { pool } = await import('../src/db/pg');
    await pool.end();
  });

  it('serves the Swagger UI', async () => {
    const res = await app.inject({ method: 'GET', url: '/docs' });
    assert.equal(res.statusCode, 200);
    assert.match(res.headers['content-type'] as string, /text\/html/);
    assert.match(res.body, /swagger/i);
  });

  it('publishes an OpenAPI 3 document covering every module', async () => {
    const res = await app.inject({ method: 'GET', url: '/docs/json' });
    assert.equal(res.statusCode, 200);
    const doc = res.json();
    assert.match(doc.openapi, /^3\./);
    assert.equal(doc.info.title, 'Vega API');
    assert.ok(doc.components.securitySchemes.bearerAuth);
    const paths = Object.keys(doc.paths);
    for (const p of [
      '/api/v1/auth/login', '/api/v1/auth/google', '/api/v1/me', '/api/v1/services', '/api/v1/vendor/register',
      '/api/v1/vendor/services', '/api/v1/admin/vendors/{id}/approve', '/api/v1/admin/categories', '/health',
    ]) assert.ok(paths.includes(p), `missing ${p}`);
    assert.ok(paths.length >= 50, `expected >= 50 paths, got ${paths.length}`);
  });

  it('documents request bodies, auth and tags', async () => {
    const doc = (await app.inject({ method: 'GET', url: '/docs/json' })).json();
    const login = doc.paths['/api/v1/auth/login'].post;
    assert.deepEqual(login.tags, ['Auth']);
    assert.ok(login.requestBody.content['application/json'].schema.properties.role.enum.includes('serviceBoy'));
    assert.equal(login.security, undefined); // public
    const approve = doc.paths['/api/v1/admin/vendors/{id}/approve'].patch;
    assert.deepEqual(approve.security, [{ bearerAuth: [] }]);
    assert.equal(approve.parameters[0].name, 'id');
    assert.ok(approve.responses['409']);
  });
});
