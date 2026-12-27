import Fastify from 'fastify';
import { validatorCompiler } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { env } from './config/env';
import { pool } from './db/pg';
import { pushSoon } from './modules/notifications/push';
import { registerErrorHandling } from './plugins/error-handler';
import { registerSecurity } from './plugins/security';
import { registerSwagger } from './plugins/swagger';
import { apiRoutes } from './routes';

export async function buildApp() {
  const app = Fastify({
    logger: env.NODE_ENV === 'test' ? false : { level: env.NODE_ENV === 'production' ? 'info' : 'debug' },
    trustProxy: true, // Render sits behind a proxy
    bodyLimit: 1_000_000,
  });

  // zod validates + types requests. Responses are documented (Swagger) but sent as-is (no response stripping).
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(() => (data) => JSON.stringify(data));

  registerErrorHandling(app);
  await registerSecurity(app);
  await registerSwagger(app); // must come before the routes so they are collected

  // Any change can leave a notification for someone's phone
  app.addHook('onResponse', async (req, reply) => {
    if (req.method !== 'GET' && reply.statusCode < 400) pushSoon();
  });

  app.get('/health', {
    schema: { tags: ['System'], summary: 'Liveness + database check', response: { 200: z.object({ status: z.literal('ok') }) } },
  }, async () => {
    await pool.query('SELECT 1');
    return { status: 'ok' };
  });

  await app.register(apiRoutes, { prefix: '/api/v1' });
  return app;
}
