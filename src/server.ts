import { buildApp } from './app';
import { env } from './config/env';
import { DB_SCHEMA } from './config/schema';
import { pool, rawQuery } from './db/pg';
import { startPushes } from './modules/notifications/push';
import { startPaymentCheck } from './modules/payments/service';

// Stop at once, with a clear message, if the database is unreachable or the migrations were not applied
async function checkDatabase() {
  let target = 'DATABASE_URL';
  try {
    const u = new URL(env.DATABASE_URL);
    target = `${u.hostname}:${u.port || 5432}/${u.pathname.slice(1)}`;
  } catch {
    /* malformed URL: fall through to the connection error */
  }
  try {
    const res = await rawQuery<{ users: string | null }>(`SELECT to_regclass('${DB_SCHEMA}.users') AS users`);
    if (!res[0].users) {
      console.error(`\nConnected to ${target}, but the "${DB_SCHEMA}" schema has no Vega tables yet.\nRun:  npm run db:apply   (or run db/migrations/*.sql in order)\n`);
      process.exit(1);
    }
  } catch (err: any) {
    const reason = err?.message || err?.errors?.map((e: any) => e.code).join(', ') || err?.code || String(err);
    console.error(`\nCannot use the database at ${target}: ${reason}\nCheck DATABASE_URL in .env (host, port, user, password, database name) and that PostgreSQL is running.\n`);
    process.exit(1);
  }
}

async function main() {
  await checkDatabase();
  const app = await buildApp();
  await app.listen({ port: env.PORT, host: '0.0.0.0' });

  const stopPaymentCheck = startPaymentCheck();
  const stopPushes = startPushes();

  const shutdown = async () => {
    stopPaymentCheck();
    await app.close();
    await stopPushes();
    await pool.end();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
