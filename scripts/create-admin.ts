// Creates (or resets the password of) an admin account.
// Usage: DATABASE_URL=... npx tsx scripts/create-admin.ts admin@example.com 'StrongPassword1!' "Admin Name"
import { one, pool, scalar } from '../src/db/pg';
import { hashPassword } from '../src/utils/crypto';

async function main() {
  const [email, password, name = 'Admin'] = process.argv.slice(2);
  if (!email || !password || password.length < 8) {
    console.error("Usage: create-admin <email> <password (min 8 chars)> [name]");
    process.exit(1);
  }
  const hash = await hashPassword(password);
  const existing = await one<{ id: string; role: string }>('fn_user_get_by_email', [email]);
  if (existing) {
    if (existing.role !== 'admin') throw new Error(`${email} already exists with role "${existing.role}"`);
    await scalar('fn_user_set_password', [existing.id, hash, true]);
    console.log(`Admin password reset for ${email}`);
  } else {
    await one('fn_user_create', [email, hash, name, null, 'admin', null, null, true, false]);
    console.log(`Admin created: ${email}`);
  }
  await pool.end();
}

main().catch((e) => {
  console.error(e.message ?? e);
  process.exit(1);
});
