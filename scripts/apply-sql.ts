// Applies db/migrations/*.sql in order, skipping files already recorded in schema_migrations.
// Optional convenience: you can also run the files yourself in any SQL client (they are idempotent
// and record themselves in schema_migrations).   Usage: DATABASE_URL=... npm run db:apply
import { readdirSync, readFileSync } from 'fs';
import path from 'path';
import { Client } from 'pg';
import { DB_SCHEMA } from '../src/config/schema';

export async function applySql(connectionString: string, root = path.resolve(process.cwd(), 'db', 'migrations')) {
  const client = new Client({ connectionString });
  await client.connect();
  try {
    await client.query(`CREATE SCHEMA IF NOT EXISTS ${DB_SCHEMA}`);
    await client.query(`SET search_path TO ${DB_SCHEMA}, public`);
    await client.query('CREATE TABLE IF NOT EXISTS schema_migrations (version text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
    const applied = new Set((await client.query('SELECT version FROM schema_migrations')).rows.map((r) => r.version as string));
    for (const f of readdirSync(root).filter((f) => f.endsWith('.sql')).sort()) {
      const version = f.replace(/\.sql$/, '');
      if (applied.has(version)) {
        console.log(`skip    ${f} (already applied)`);
        continue;
      }
      await client.query(readFileSync(path.join(root, f), 'utf8'));
      console.log(`applied ${f}`);
    }
  } finally {
    await client.end();
  }
}

if (require.main === module) {
  // Prefer unpooled connection for migrations (required for session-level operations)
  const url = process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL;
  if (!url) {
    console.error('Set DATABASE_URL or DATABASE_URL_UNPOOLED first');
    process.exit(1);
  }
  applySql(url).catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
