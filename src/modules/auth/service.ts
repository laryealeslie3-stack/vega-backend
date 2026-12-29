import { randomUUID } from 'crypto';
import { OAuth2Client } from 'google-auth-library';
import { env } from '../../config/env';
import { one, scalar } from '../../db/pg';
import { signAccessToken, type Role } from '../../plugins/auth';
import { hashPassword, keyedHash, randomCode, randomToken, sha256, verifyPassword } from '../../utils/crypto';
import { AppError, badRequest, conflict, forbidden, notFound, unauthorized } from '../../utils/errors';
import { sendEmail } from '../../utils/mailer';

const DAY_MS = 24 * 60 * 60 * 1000;
const refreshExpiry = () => new Date(Date.now() + env.REFRESH_TOKEN_TTL_DAYS * DAY_MS);

// Row returned by the fn_user_* functions (users table, camelCased)
export interface DbUser {
  id: string;
  email: string;
  name: string;
  phone: string | null;
  role: Role;
  status: 'active' | 'inactive' | 'suspended';
  avatarUrl: string | null;
  googleId: string | null;
  emailVerifiedAt: string | null;
  mustChangePassword: boolean;
  passwordHash: string | null;
  preferences: Record<string, unknown>;
}

// Shape expected by the frontend `User` type (src/store/slices/authSlice.ts). Never includes secrets.
export function serializeUser(user: DbUser) {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    phone: user.phone ?? '',
    role: user.role,
    avatar: user.avatarUrl ?? undefined,
    mustChangePassword: user.mustChangePassword,
    preferences: user.preferences,
  };
}

export async function startSession(user: DbUser) {
  const refreshToken = randomToken();
  await scalar('fn_refresh_token_create', [user.id, sha256(refreshToken), randomUUID(), refreshExpiry()]);
  // `token` is the access token (the frontend stores it as `token`)
  return { user: serializeUser(user), token: signAccessToken({ id: user.id, role: user.role }), refreshToken };
}

function assertActive(user: DbUser) {
  if (user.status !== 'active') throw forbidden('This account is not active', 'ACCOUNT_DISABLED');
}

export async function register(input: { email: string; password: string; name: string; phone?: string }) {
  if (await one('fn_user_get_by_email', [input.email])) {
    throw conflict('An account with this email already exists', 'EMAIL_TAKEN');
  }
  const user = await one<DbUser>('fn_user_create', [
    input.email,
    await hashPassword(input.password),
    input.name,
    input.phone ?? null,
    'user', // public registration creates customers only; vendors use /vendor/register
    null,
    null,
    false,
    false,
  ]);
  return startSession(user!);
}

export async function login(input: { email: string; password: string; role?: Role }) {
  const user = await one<DbUser>('fn_user_get_by_email', [input.email]);
  const ok = user?.passwordHash ? await verifyPassword(user.passwordHash, input.password) : false;
  if (!user || !ok) throw unauthorized('Invalid email or password', 'INVALID_CREDENTIALS');
  if (input.role && user.role !== input.role) {
    throw forbidden(`This account is not registered as ${input.role}`, 'ROLE_MISMATCH');
  }
  if (user.role === 'vendor' && user.status === 'inactive') {
    // Vendor applications stay inactive until an admin approves them
    const vendor = await one<{ status: string; rejectionReason: string | null }>('fn_vendor_get_by_user', [user.id]);
    if (vendor?.status === 'pending' || vendor?.status === 'under_review') {
      throw forbidden('Your application is under review. We will get back to you within 2-3 business days.', 'VENDOR_PENDING');
    }
    if (vendor?.status === 'rejected') {
      throw forbidden(`Your application was rejected${vendor.rejectionReason ? `: ${vendor.rejectionReason}` : '.'}`, 'VENDOR_REJECTED');
    }
  }
  if (user.role === 'vendor' && user.status === 'suspended') throw forbidden('Your account has been suspended', 'VENDOR_SUSPENDED');
  assertActive(user);
  return startSession(user);
}

let googleClient: OAuth2Client | null = null;

export async function loginWithGoogle(idToken: string) {
  if (env.googleClientIds.length === 0) {
    throw new AppError(503, 'GOOGLE_NOT_CONFIGURED', 'Google sign-in is not configured on the server');
  }
  googleClient ??= new OAuth2Client();
  let payload;
  try {
    const ticket = await googleClient.verifyIdToken({ idToken, audience: env.googleClientIds });
    payload = ticket.getPayload();
  } catch {
    throw unauthorized('Invalid Google token', 'INVALID_GOOGLE_TOKEN');
  }
  if (!payload?.sub || !payload.email || !payload.email_verified) {
    throw unauthorized('Google account email is not verified', 'INVALID_GOOGLE_TOKEN');
  }

  let user = await one<DbUser>('fn_user_get_by_google_id', [payload.sub]);
  if (!user) {
    const existing = await one<DbUser>('fn_user_get_by_email', [payload.email]);
    if (existing) {
      // Google sign-in is for customers only; never link it to vendor/serviceBoy/admin accounts
      if (existing.role !== 'user') {
        throw forbidden('Google sign-in is only available for customer accounts', 'ROLE_MISMATCH');
      }
      user = await one<DbUser>('fn_user_link_google', [existing.id, payload.sub, payload.picture ?? null]);
    } else {
      user = await one<DbUser>('fn_user_create', [
        payload.email,
        null,
        payload.name ?? payload.email.split('@')[0],
        null,
        'user',
        payload.sub,
        payload.picture ?? null,
        true,
        false,
      ]);
    }
  }
  assertActive(user!);
  return startSession(user!);
}

export async function refresh(refreshToken: string) {
  const newToken = randomToken();
  const res = await one<{ status: string; userId: string | null }>('fn_refresh_token_rotate', [
    sha256(refreshToken),
    sha256(newToken),
    refreshExpiry(),
  ]);
  if (res?.status === 'disabled') throw forbidden('This account is not active', 'ACCOUNT_DISABLED');
  if (res?.status !== 'ok' || !res.userId) throw unauthorized('Invalid refresh token', 'INVALID_REFRESH_TOKEN');
  const user = await one<DbUser>('fn_user_get_by_id', [res.userId]);
  if (!user) throw unauthorized('Invalid refresh token', 'INVALID_REFRESH_TOKEN');
  return { user: serializeUser(user), token: signAccessToken({ id: user.id, role: user.role }), refreshToken: newToken };
}

export async function logout(refreshToken?: string) {
  if (refreshToken) await scalar('fn_refresh_token_revoke', [sha256(refreshToken)]);
}

const RESET_CODE_MINUTES = 10;
const resetCodeHash = (userId: string, code: string) => keyedHash(`password-reset:${userId}:${code}`, env.JWT_ACCESS_SECRET);

/** Only active customers can reset their password themselves */
async function customerByEmail(email: string) {
  const user = await one<DbUser>('fn_user_get_by_email', [email]);
  return user && user.role === 'user' && user.status === 'active' ? user : null;
}

export async function forgotPassword(email: string) {
  const user = await customerByEmail(email);
  if (!user) return; // never reveal whether the email exists
  const code = randomCode();
  const expires = new Date(Date.now() + RESET_CODE_MINUTES * 60 * 1000);
  if (!(await scalar<boolean>('fn_password_reset_start', [user.id, resetCodeHash(user.id, code), expires]))) return;
  // Not awaited: a slower answer would show that the account exists
  void sendEmail(
    user.email,
    'Your Vega password reset code',
    `Your code to reset your Vega password is: ${code}\n\nIt works for ${RESET_CODE_MINUTES} minutes. Type it in the app and choose a new password.\n\nDid you not ask for this? Then ignore this email; your password stays the same. Never share this code with anyone.`,
    `<div style="font-family:Arial,sans-serif;max-width:480px;margin:0 auto;padding:24px;color:#1f2937">
<h2 style="color:#4d43fe;margin:0 0 16px">Vega</h2>
<p>Use this code to reset your password:</p>
<p style="font-size:32px;font-weight:bold;letter-spacing:8px;background:#f3f4f6;border-radius:12px;padding:16px;text-align:center">${code}</p>
<p>It works for ${RESET_CODE_MINUTES} minutes. Type it in the app and choose a new password.</p>
<p style="color:#6b7280;font-size:13px">Did you not ask for this? Then ignore this email; your password stays the same. Never share this code with anyone.</p>
</div>`,
  );
}

export async function resetPassword(email: string, code: string, password: string) {
  const passwordHash = await hashPassword(password);
  const user = await customerByEmail(email);
  const ok = user && (await scalar<boolean>('fn_password_reset_finish', [user.id, resetCodeHash(user.id, code), passwordHash]));
  if (!ok) throw badRequest('This code is wrong or has expired. Check it, or ask for a new one.', 'INVALID_RESET_CODE');
}

/** For good: the name and everything personal is gone at once. Bookings and payments stay without the person. */
export async function deleteAccount(userId: string, password?: string) {
  const user = await one<DbUser>('fn_user_get_by_id', [userId]);
  if (!user) throw notFound('User not found');
  if (user.passwordHash && !(password && (await verifyPassword(user.passwordHash, password)))) {
    throw badRequest('This password is not correct', 'WRONG_PASSWORD');
  }
  await scalar('fn_account_delete', [userId]);
  void sendEmail(
    user.email,
    'Your Vega account was deleted',
    `Hello ${user.name},\n\nyour Vega account was deleted, with your contact details, addresses and messages. We only keep the records of past bookings and payments that the law asks for, without your name.\n\nWas this not you? Please contact us at once: ${env.APP_URL}/support.html\n\nVega`,
  );
}

export async function changePassword(userId: string, currentPassword: string, newPassword: string) {
  const user = await one<DbUser>('fn_user_get_by_id', [userId]);
  if (!user?.passwordHash || !(await verifyPassword(user.passwordHash, currentPassword))) {
    throw unauthorized('Current password is incorrect', 'INVALID_CREDENTIALS');
  }
  await scalar('fn_user_set_password', [userId, await hashPassword(newPassword), true]);
}
