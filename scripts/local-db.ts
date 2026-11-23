// Optional local PostgreSQL (no install needed) with the db/*.sql scripts applied. Data lives in ./.pgdata
// Usage: npm run db:local   ->  DATABASE_URL=postgresql://postgres:postgres@localhost:5433/vega
import { existsSync } from 'fs';
import path from 'path';
import EmbeddedPostgres from 'embedded-postgres';
import { applySql } from './apply-sql';

const databaseDir = path.resolve(process.cwd(), '.pgdata');
const port = Number(process.env.LOCAL_DB_PORT ?? 5433);

async function main() {
  const pg = new EmbeddedPostgres({ databaseDir, user: 'postgres', password: 'postgres', port, persistent: true });
  const fresh = !existsSync(path.join(databaseDir, 'PG_VERSION'));
  if (fresh) await pg.initialise();
  await pg.start();
  if (fresh) await pg.createDatabase('vega');
  const url = `postgresql://postgres:postgres@localhost:${port}/vega`;
  await applySql(url);
  console.log(`Local PostgreSQL running: ${url}  (Ctrl+C to stop)`);

  const stop = async () => {
    await pg.stop();
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
