import 'dotenv/config';
import { z } from 'zod';

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().default(4000),
  DATABASE_URL: z.string().min(1),
  JWT_ACCESS_SECRET: z.string().min(32, 'JWT_ACCESS_SECRET must be at least 32 chars'),
  ACCESS_TOKEN_TTL: z.string().default('10m'),
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().default(30),
  CORS_ORIGINS: z.string().default('*'),
  DOCS_ENABLED: z.enum(['true', 'false']).default('true'), // Swagger UI at /docs
  GOOGLE_CLIENT_IDS: z.string().default(''),
  APP_URL: z.string().default('https://vegaoperation.com'),
  RESEND_API_KEY: z.string().optional(),
  MAIL_FROM: z.string().default('Vega <no-reply@vegaoperation.com>'),
});

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  console.error('Invalid environment configuration:', z.flattenError(parsed.error).fieldErrors);
  process.exit(1);
}

export const env = {
  ...parsed.data,
  docsEnabled: parsed.data.DOCS_ENABLED === 'true',
  googleClientIds: parsed.data.GOOGLE_CLIENT_IDS.split(',')
    .map((s) => s.trim())
    .filter(Boolean),
  corsOrigins: parsed.data.CORS_ORIGINS === '*' ? true : parsed.data.CORS_ORIGINS.split(',').map((s) => s.trim()),
};
