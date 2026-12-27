import { Pool, types, type PoolClient } from 'pg';
import { env } from '../config/env';
import { DB_SCHEMA } from '../config/schema';

// numeric -> number, bigint -> number (money and counts are well within safe range)
types.setTypeParser(1700, (v) => parseFloat(v));
types.setTypeParser(20, (v) => parseInt(v, 10));
// date -> 'YYYY-MM-DD'; a Date object would become midnight of the server's time zone, often the day before
types.setTypeParser(1082, (v) => v);

// Every Vega object lives in the `vega` schema. Function bodies resolve table names through the search path.
// Note: Neon pooled connections don't support startup parameters, so we set search_path via pool event instead.
export const pool = new Pool({ connectionString: env.DATABASE_URL, max: 10 });

// Set search_path on each new connection (required for Neon pooled connections)
pool.on('connect', async (client) => {
  await client.query(`SET search_path TO ${DB_SCHEMA}, public`);
});

/** Run a raw query with search_path explicitly set (for bootstrap checks before pool events fire reliably) */
export async function rawQuery<T = any>(sql: string): Promise<T[]> {
  const client = await pool.connect();
  try {
    await client.query(`SET search_path TO ${DB_SCHEMA}, public`);
    const res = await client.query(sql);
    return res.rows as T[];
  } finally {
    client.release();
  }
}

type Queryable = Pick<PoolClient, 'query'>;

const camel = (s: string) => s.replace(/_([a-z0-9])/g, (_, c: string) => c.toUpperCase());

/** snake_case column names -> camelCase keys (top level only; jsonb contents are left as authored). */
export function camelize<T = any>(row: Record<string, unknown>): T {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) out[camel(k)] = v;
  return out as T;
}

function assertName(name: string) {
  if (!/^[a-zA-Z_][a-zA-Z0-9_.]*$/.test(name)) throw new Error(`Invalid function name: ${name}`);
}
const placeholders = (n: number) => Array.from({ length: n }, (_, i) => `$${i + 1}`).join(', ');

/** SELECT * FROM fn(args) -> camelCased rows. For functions returning SETOF / TABLE. */
export async function rows<T = any>(fn: string, args: unknown[] = [], client: Queryable = pool): Promise<T[]> {
  assertName(fn);
  const res = await client.query(`SELECT * FROM ${fn}(${placeholders(args.length)})`, args as any[]);
  return res.rows.map((r) => camelize<T>(r));
}

/** First row or null. */
export async function one<T = any>(fn: string, args: unknown[] = [], client: Queryable = pool): Promise<T | null> {
  return (await rows<T>(fn, args, client))[0] ?? null;
}

/** SELECT fn(args) -> scalar value (boolean / int / text functions). Use for void functions too. */
export async function scalar<T = any>(fn: string, args: unknown[] = [], client: Queryable = pool): Promise<T> {
  assertName(fn);
  const res = await client.query(`SELECT ${fn}(${placeholders(args.length)}) AS value`, args as any[]);
  return res.rows[0]?.value as T;
}

export async function withTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}
