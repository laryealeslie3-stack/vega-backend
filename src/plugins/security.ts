import type { FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import { env } from '../config/env';

export async function registerSecurity(app: FastifyInstance) {
  // CSP is off: this is a JSON API, and Swagger UI needs inline scripts. Other helmet headers stay on.
  await app.register(helmet, { contentSecurityPolicy: false });
  await app.register(cors, { origin: env.corsOrigins, methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] });
  await app.register(rateLimit, { max: 300, timeWindow: '1 minute' }); // credential routes set stricter limits
}

/** Per-route limit for credential/registration endpoints. Disabled when NODE_ENV=test so suites can hammer them. */
export const strictLimit = (max: number): false | { max: number; timeWindow: string } =>
  env.NODE_ENV === 'test' ? false : { max, timeWindow: '1 minute' };
