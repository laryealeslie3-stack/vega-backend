import type { FastifyInstance } from 'fastify';
import { hasZodFastifySchemaValidationErrors } from 'fastify-type-provider-zod';
import { env } from '../config/env';
import { AppError } from '../utils/errors';

// Every error leaves the API as { message, code, errors? } (the mobile client reads `message`).
const VG_NAMES: Record<number, string> = { 400: 'BAD_REQUEST', 403: 'FORBIDDEN', 404: 'NOT_FOUND', 409: 'CONFLICT' };

// Connection / credential / availability problems with PostgreSQL (configuration, not a bug in the request)
const DB_UNREACHABLE = new Set(['ECONNREFUSED', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN', '57P01', '57P03', '08001', '08006', '28000', '28P01', '3D000']);
// What to tell the user when a unique constraint refuses a duplicate
const DUPLICATE_MESSAGES: Record<string, string> = {
  service_areas_name_city_state_key: 'This location already exists.',
  categories_name_key: 'A category with this name already exists.',
  uq_categories_slug: 'A category with this name already exists.',
  promotions_code_key: 'This promo code already exists.',
};
const isProduction = env.NODE_ENV === 'production';

export function registerErrorHandling(app: FastifyInstance) {
  app.setErrorHandler((err: any, req, reply) => {
    // Request validation (zod) -> 400 with per-field messages
    if (hasZodFastifySchemaValidationErrors(err)) {
      const fields: Record<string, string[]> = {};
      for (const v of err.validation) {
        const key = (v.instancePath || '').replace(/^\//, '').replace(/\//g, '.') || String((err as any).validationContext ?? 'request');
        (fields[key] ??= []).push(v.message ?? 'Invalid value');
      }
      const [firstKey, firstMsgs] = Object.entries(fields)[0] ?? ['request', ['Invalid request']];
      return reply.code(400).send({ message: `${firstKey}: ${firstMsgs[0]}`, code: 'VALIDATION_ERROR', errors: fields });
    }
    if (err instanceof AppError) {
      return reply.code(err.statusCode).send({ message: err.message, code: err.code, errors: err.errors });
    }
    // Business-rule errors raised by DB functions: SQLSTATE 'VGnnn' where nnn = HTTP status
    if (typeof err.code === 'string' && /^VG[0-9]{3}$/.test(err.code)) {
      const status = Number(err.code.slice(2));
      return reply.code(status).send({ message: err.message, code: VG_NAMES[status] ?? 'ERROR' });
    }
    if (err.code === '22P02') return reply.code(400).send({ message: 'Invalid value in request', code: 'BAD_REQUEST' });
    if (err.code === '23503') return reply.code(400).send({ message: 'Referenced record does not exist', code: 'BAD_REQUEST' });
    if (err.code === '23505') {
      // PostgreSQL unique_violation raised by a DB function
      const emailTaken = String(err.constraint ?? '').includes('email');
      return reply.code(409).send({
        message: emailTaken ? 'An account with this email already exists' : DUPLICATE_MESSAGES[err.constraint] ?? 'This already exists.',
        code: emailTaken ? 'EMAIL_TAKEN' : 'CONFLICT',
      });
    }
    if (err.statusCode === 429) return reply.code(429).send({ message: 'Too many requests. Please try again shortly.', code: 'RATE_LIMITED' });
    if (err.statusCode && err.statusCode < 500) {
      return reply.code(err.statusCode).send({ message: err.message, code: err.code ?? 'BAD_REQUEST' });
    }
    req.log.error(err);
    // The database cannot be reached or rejected the login: say so (503) instead of a bare 500
    if (DB_UNREACHABLE.has(err.code)) {
      return reply.code(503).send({
        message: 'The database is not reachable. Please try again shortly.',
        code: 'DATABASE_UNAVAILABLE',
        ...(isProduction ? {} : { detail: `${err.code}: check DATABASE_URL in .env and that PostgreSQL is running` }),
      });
    }
    // Missing function/table usually means the migrations were not applied to the vega schema
    const hint = err.code === '42883' || err.code === '42P01' ? ' (run npm run db:apply: the vega schema looks incomplete)' : '';
    return reply.code(500).send({
      message: 'Internal server error',
      code: 'INTERNAL_ERROR',
      ...(isProduction ? {} : { detail: `${err.message ?? err.code}${hint}` }),
    });
  });

  app.setNotFoundHandler((_req, reply) => reply.code(404).send({ message: 'Route not found', code: 'NOT_FOUND' }));
}
