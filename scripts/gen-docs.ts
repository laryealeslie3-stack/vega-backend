// Generates docs/generated/*.md from the REAL code and database so they cannot drift:
//   endpoints.md  — every API route, from the OpenAPI spec the server publishes
//   database.md   — tables, relationships (Mermaid ERDs per domain) and the DB function catalogue,
//                   read from a throwaway PostgreSQL that has all migrations applied
// Usage: npm run docs:gen
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import EmbeddedPostgres from 'embedded-postgres';
import { applySql } from './apply-sql';
import { DB_SCHEMA } from '../src/config/schema';

const OUT = path.resolve(process.cwd(), 'docs', 'generated');

// How tables are grouped in the diagrams, and which ones the API already uses (the rest are reserved for later modules)
const GROUPS: Record<string, string[]> = {
  'Identity and customer data': ['users', 'refresh_tokens', 'password_resets', 'device_tokens', 'addresses', 'quote_requests'],
  'Vendors, catalogue and team': ['vendors', 'vendor_documents', 'vendor_categories', 'vendor_areas', 'service_areas', 'categories', 'services', 'service_area_map', 'service_requests', 'service_boys', 'vendor_availability', 'vendor_time_off'],
  'Pricing and settings': ['pricing_rules', 'vendor_pricing_overrides', 'platform_settings', 'banners', 'promotions', 'promo_redemptions'],
  'Bookings': ['bookings', 'booking_items', 'booking_events', 'job_media', 'job_notes', 'job_issues', 'reviews'],
  'Money, communication and audit (mostly reserved)': ['wallets', 'wallet_transactions', 'payments', 'payouts', 'earnings', 'stripe_events', 'conversations', 'messages', 'complaints', 'notifications', 'admin_audit_log'],
};
const IN_USE = new Set([
  'users', 'refresh_tokens', 'password_resets', 'device_tokens', 'addresses', 'quote_requests', 'vendors', 'vendor_categories', 'vendor_areas',
  'service_areas', 'categories', 'services', 'service_area_map', 'service_requests', 'service_boys', 'pricing_rules', 'vendor_pricing_overrides',
  'platform_settings', 'banners', 'bookings', 'booking_items', 'booking_events', 'job_notes', 'admin_audit_log', 'schema_migrations',
]);

const mermaidType = (t: string) => t.replace(/[^a-zA-Z0-9_]/g, '_').replace(/_+$/, '') || 'text';


// ---------- OpenAPI (JSON Schema) -> TypeScript, for docs/generated/api-types.ts ----------
type J = any;
const PAD = '  ';
// OpenAPI 3.0 marks nullable fields with `nullable: true`
function tsType(s: J, depth = 0): string {
  const base = tsTypeBase(s, depth);
  return s && s.nullable === true && base !== 'null' && base !== 'unknown' ? `${base} | null` : base;
}
function tsTypeBase(s: J, depth = 0): string {
  if (!s || typeof s !== 'object') return 'unknown';
  if (s.anyOf || s.oneOf) {
    const parts = [...new Set<string>((s.anyOf ?? s.oneOf).map((x: J) => tsType(x, depth)))];
    return parts.length ? parts.join(' | ') : 'unknown';
  }
  if (s.allOf) return s.allOf.map((x: J) => tsType(x, depth)).join(' & ');
  if (s.enum) return s.enum.map((v: unknown) => JSON.stringify(v)).join(' | ');
  if (s.const !== undefined) return JSON.stringify(s.const);
  const types: string[] = Array.isArray(s.type) ? s.type : s.type ? [s.type] : [];
  if (types.length > 1) return [...new Set(types.map((x) => tsType({ ...s, type: x }, depth)))].join(' | ');
  switch (types[0]) {
    case 'string':
      return 'string';
    case 'integer':
    case 'number':
      return 'number';
    case 'boolean':
      return 'boolean';
    case 'null':
      return 'null';
    case 'array': {
      const inner = tsType(s.items, depth);
      return /[|&]/.test(inner) ? `(${inner})[]` : `${inner}[]`;
    }
    case 'object':
      return objectType(s, depth);
  }
  return s.properties ? objectType(s, depth) : 'unknown';
}
function objectType(s: J, depth: number): string {
  const props: Record<string, J> = s.properties ?? {};
  const keys = Object.keys(props);
  if (!keys.length) {
    return s.additionalProperties && typeof s.additionalProperties === 'object' ? `Record<string, ${tsType(s.additionalProperties, depth)}>` : 'Record<string, unknown>';
  }
  const required = new Set<string>(s.required ?? []);
  const pad = PAD.repeat(depth + 1);
  const lines = keys.map((k) => {
    const p = props[k];
    const doc = p?.description ? `${pad}/** ${String(p.description).replace(/\*\//g, '* /').replace(/\s*\n\s*/g, ' ')} */\n` : '';
    const name = /^[A-Za-z_$][\w$]*$/.test(k) ? k : JSON.stringify(k);
    return `${doc}${pad}${name}${required.has(k) ? '' : '?'}: ${tsType(p, depth + 1)};`;
  });
  return `{\n${lines.join('\n')}\n${PAD.repeat(depth)}}`;
}
function paramsType(list: J[]): string {
  return `{ ${list.map((p) => `${/^[A-Za-z_$][\w$]*$/.test(p.name) ? p.name : JSON.stringify(p.name)}${p.required ? '' : '?'}: ${tsType(p.schema)}`).join('; ')} }`;
}
function apiTypes(spec: J): string {
  const entries: { key: string; summary: string; tag: string; body: string }[] = [];
  const items: { path: string; method: string; op: J }[] = [];
  for (const [p, item] of Object.entries<J>(spec.paths)) for (const [m, op] of Object.entries<J>(item)) items.push({ path: p, method: m, op });
  items.sort((a, b) => a.path.localeCompare(b.path) || a.method.localeCompare(b.method));
  for (const { path: p, method, op } of items) {
    const key = `${method.toUpperCase()} ${p.replace('/api/v1', '') || '/'}`;
    const params: J[] = op.parameters ?? [];
    const parts: string[] = [];
    const pathP = params.filter((x) => x.in === 'path');
    const queryP = params.filter((x) => x.in === 'query');
    if (pathP.length) parts.push(`params: ${paramsType(pathP)};`);
    if (queryP.length) parts.push(`query: ${paramsType(queryP)};`);
    const body = op.requestBody?.content?.['application/json']?.schema;
    if (body) parts.push(`body: ${tsType(body, 2)};`);
    const okCode = ['200', '201'].find((c) => op.responses?.[c]);
    const resp = okCode ? op.responses[okCode].content?.['application/json']?.schema : undefined;
    parts.push(`response: ${resp ? tsType(resp, 2) : 'null'};`);
    entries.push({ key, summary: op.summary ?? '', tag: op.tags?.[0] ?? '', body: parts.map((x) => `    ${x}`).join('\n') });
  }
  let out = `/* eslint-disable */
// GENERATED by \`npm run docs:gen\` from the live OpenAPI spec — do not edit by hand.
// Every request and response of the Vega API (${entries.length} endpoints). Paths are relative to the API base URL (…/api/v1).
//
//   import type { ApiBody, ApiResponse } from './api-types';
//   type LoginResult = ApiResponse<'POST /auth/login'>;      // { user, token, refreshToken }
//   type LoginBody   = ApiBody<'POST /auth/login'>;          // { email, password, role? }

/** Every error has this shape (non-2xx). */
export interface ApiErrorBody {
  message: string;
  code: string;
  errors?: Record<string, string[]>;
  /** Development only (never in production). */
  detail?: string;
}

export interface ApiEndpoints {
`;
  for (const e of entries) out += `  /** ${e.summary}${e.tag ? ` — ${e.tag}` : ''} */\n  '${e.key}': {\n${e.body}\n  };\n`;
  out += `}

export type EndpointKey = keyof ApiEndpoints;
export type ApiResponse<K extends EndpointKey> = ApiEndpoints[K]['response'];
export type ApiBody<K extends EndpointKey> = ApiEndpoints[K] extends { body: infer B } ? B : never;
export type ApiQuery<K extends EndpointKey> = ApiEndpoints[K] extends { query: infer Q } ? Q : never;
export type ApiParams<K extends EndpointKey> = ApiEndpoints[K] extends { params: infer P } ? P : never;
`;
  return out;
}

async function endpoints() {
  process.env.NODE_ENV = 'test';
  process.env.DATABASE_URL ??= 'postgresql://postgres:postgres@localhost:1/none';
  process.env.JWT_ACCESS_SECRET ??= 'docs-generation-secret-docs-generation-secret';
  process.env.DOCS_ENABLED = 'true';
  const { buildApp } = await import('../src/app');
  const app = await buildApp();
  await app.ready();
  const spec = (await app.inject({ method: 'GET', url: '/docs/json' })).json();
  await app.close();
  writeFileSync(path.join(OUT, 'api-types.ts'), apiTypes(spec));
  const { pool } = await import('../src/db/pg');
  await pool.end();

  const rows: { tag: string; method: string; path: string; auth: string; summary: string }[] = [];
  for (const [p, item] of Object.entries<any>(spec.paths)) {
    for (const [method, op] of Object.entries<any>(item)) {
      rows.push({ tag: op.tags?.[0] ?? 'Other', method: method.toUpperCase(), path: p, auth: op.security ? 'Bearer' : 'Public', summary: op.summary ?? '' });
    }
  }
  const order: string[] = spec.tags.map((t: any) => t.name);
  const tags = [...new Set(rows.map((r) => r.tag))].sort((a, b) => order.indexOf(a) - order.indexOf(b));
  let md = `# API endpoint catalogue\n\n> Generated from the live OpenAPI spec by \`npm run docs:gen\` — do not edit by hand.\n> ${rows.length} endpoints. Interactive version: \`/docs\` (Swagger UI). Base path \`/api/v1\` unless shown otherwise.\n\n`;
  for (const tag of tags) {
    const desc = spec.tags.find((t: any) => t.name === tag)?.description ?? '';
    md += `## ${tag}\n\n${desc ? desc + '\n\n' : ''}| Method | Path | Access | Purpose |\n|---|---|---|---|\n`;
    for (const r of rows.filter((x) => x.tag === tag).sort((a, b) => a.path.localeCompare(b.path) || a.method.localeCompare(b.method))) {
      md += `| \`${r.method}\` | \`${r.path}\` | ${r.auth} | ${r.summary.replace(/\|/g, '/')} |\n`;
    }
    md += '\n';
  }
  writeFileSync(path.join(OUT, 'endpoints.md'), md);
  return rows.length;
}

async function database() {
  const port = 7900 + Math.floor(Math.random() * 90);
  const dir = mkdtempSync(path.join(tmpdir(), 'vega-docs-'));
  const pg = new EmbeddedPostgres({ databaseDir: dir, user: 'postgres', password: 'postgres', port, persistent: false });
  await pg.initialise();
  await pg.start();
  await pg.createDatabase('vega');
  const url = `postgresql://postgres:postgres@localhost:${port}/vega`;
  await applySql(url);

  const { Client } = await import('pg');
  const c = new Client({ connectionString: url });
  await c.connect();
  const tables = (await c.query(`SELECT table_name FROM information_schema.tables WHERE table_schema='${DB_SCHEMA}' AND table_type='BASE TABLE' ORDER BY 1`)).rows.map((r) => r.table_name as string);
  const cols = (await c.query(`SELECT table_name, column_name, data_type, udt_name, is_nullable FROM information_schema.columns WHERE table_schema='${DB_SCHEMA}' ORDER BY table_name, ordinal_position`)).rows;
  const pks = (await c.query(`SELECT tc.table_name, kcu.column_name FROM information_schema.table_constraints tc JOIN information_schema.key_column_usage kcu ON kcu.constraint_name=tc.constraint_name AND kcu.table_schema=tc.table_schema WHERE tc.constraint_type='PRIMARY KEY' AND tc.table_schema='${DB_SCHEMA}'`)).rows;
  const fks = (await c.query(`SELECT cl.relname AS child, a.attname AS child_col, pcl.relname AS parent FROM pg_constraint con JOIN pg_class cl ON cl.oid=con.conrelid JOIN pg_class pcl ON pcl.oid=con.confrelid JOIN pg_namespace n ON n.oid=cl.relnamespace JOIN pg_attribute a ON a.attrelid=con.conrelid AND a.attnum = ANY (con.conkey) WHERE con.contype='f' AND n.nspname='${DB_SCHEMA}' ORDER BY 1,2`)).rows;
  const fns = (await c.query(`SELECT p.proname AS name, pg_get_function_identity_arguments(p.oid) AS args, pg_get_function_result(p.oid) AS result FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='${DB_SCHEMA}' AND p.proname LIKE 'fn\\_%' ORDER BY 1`)).rows;
  const views = (await c.query(`SELECT table_name FROM information_schema.views WHERE table_schema='${DB_SCHEMA}' AND table_name LIKE 'v\\_%' ORDER BY 1`)).rows.map((r) => r.table_name as string);
  const migrations = (await c.query(`SELECT version FROM ${DB_SCHEMA}.schema_migrations ORDER BY version`)).rows.map((r) => r.version as string);
  await c.end();
  await Promise.race([pg.stop().catch(() => undefined), new Promise((r) => setTimeout(r, 20000))]);
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  } catch {
    /* ignore */
  }

  const pkSet = new Set(pks.map((r) => `${r.table_name}.${r.column_name}`));
  const fkSet = new Map(fks.map((r) => [`${r.child}.${r.child_col}`, r.parent as string]));
  const keyCol = (name: string) => ['status', 'name', 'code', 'email', 'role', 'rule_key', 'total', 'scheduled_at', 'slug'].includes(name);

  let md = `# Database reference\n\n> Generated from a PostgreSQL with every migration applied (schema \`${DB_SCHEMA}\`), by \`npm run docs:gen\` — do not edit by hand.\n> ${tables.length} tables · ${views.length} views · ${fns.length} \`fn_*\` functions · migrations: ${migrations.join(', ')}.\n\n`;
  md += `Legend: **in use** = read or written by the current API; **reserved** = created up front for a later module (payments, chat, reviews, ...), no endpoint touches it yet.\n\n`;

  for (const [group, names] of Object.entries(GROUPS)) {
    const inGroup = names.filter((n) => tables.includes(n));
    md += `## ${group}\n\n\`\`\`mermaid\nerDiagram\n`;
    const stubs = new Set<string>();
    const rel: string[] = [];
    for (const t of inGroup) {
      for (const f of fks.filter((x) => x.child === t)) {
        rel.push(`  ${f.parent} ||--o{ ${t} : "${f.child_col}"`);
        if (!inGroup.includes(f.parent)) stubs.add(f.parent);
      }
    }
    for (const t of inGroup) {
      md += `  ${t} {\n`;
      for (const col of cols.filter((x) => x.table_name === t)) {
        const key = `${t}.${col.column_name}`;
        const flags = [pkSet.has(key) ? 'PK' : '', fkSet.has(key) ? 'FK' : ''].filter(Boolean).join(',');
        if (!flags && !keyCol(col.column_name)) continue;
        md += `    ${mermaidType(col.udt_name)} ${col.column_name}${flags ? ' ' + flags : ''}\n`;
      }
      md += `  }\n`;
    }
    for (const s of stubs) md += `  ${s} {\n    uuid id PK\n  }\n`;
    md += [...new Set(rel)].join('\n') + `\n\`\`\`\n\n`;
    md += `| Table | Status | Columns |\n|---|---|---|\n`;
    for (const t of inGroup) {
      md += `| \`${t}\` | ${IN_USE.has(t) ? 'in use' : 'reserved'} | ${cols.filter((x) => x.table_name === t).length} |\n`;
    }
    md += '\n';
  }
  const listed = new Set(Object.values(GROUPS).flat());
  const other = tables.filter((t) => !listed.has(t));
  if (other.length) md += `## Other tables\n\n${other.map((t) => `- \`${t}\``).join('\n')}\n\n`;

  md += `## Views (typed row shapes returned by functions)\n\n${views.map((v) => `- \`${v}\``).join('\n')}\n\n`;
  md += `## Function catalogue\n\nAll data access goes through these functions (see DESIGN.md for the conventions).\n\n| Function | Arguments | Returns |\n|---|---|---|\n`;
  for (const f of fns) {
    const shorten = (s: string) => (s.length > 140 ? s.slice(0, 137) + '...' : s).replace(/\|/g, '/');
    md += `| \`${f.name}\` | \`${shorten(f.args || '')}\` | \`${shorten(f.result)}\` |\n`;
  }
  writeFileSync(path.join(OUT, 'database.md'), md);
  return { tables: tables.length, fns: fns.length, views: views.length };
}

async function main() {
  mkdirSync(OUT, { recursive: true });
  void readdirSync;
  const db = await database();
  process.env.DATABASE_URL = 'postgresql://postgres:postgres@localhost:1/none';
  const n = await endpoints();
  console.log(`docs/generated written: ${n} endpoints, ${db.tables} tables, ${db.views} views, ${db.fns} functions`);
  setTimeout(() => process.exit(0), 500);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
