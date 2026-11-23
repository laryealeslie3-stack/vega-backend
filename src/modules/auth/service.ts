import { randomUUID } from 'crypto';
import { OAuth2Client } from 'google-auth-library';
import { env } from '../../config/env';
import { one, scalar } from '../../db/pg';
import { signAccessToken, type Role } from '../../plugins/auth';
import { hashPassword, randomToken, sha256, verifyPassword } from '../../utils/crypto';
import { AppError, badRequest, conflict, forbidden, unauthorized } from '../../utils/errors';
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

export async function forgotPassword(email: string) {
  const user = await one<DbUser>('fn_user_get_by_email', [email]);
  if (!user || !user.passwordHash || user.status !== 'active') return; // never reveal whether the email exists
  const token = randomToken(32);
  await scalar('fn_password_reset_create', [user.id, sha256(token), new Date(Date.now() + 60 * 60 * 1000)]);
  await sendEmail(
    user.email,
    'Reset your Vega password',
    `Use this link to reset your password (valid for 1 hour):\n${env.APP_URL}/reset-password?token=${token}`,
  );
}

export async function resetPassword(token: string, password: string) {
  const ok = await scalar<boolean>('fn_password_reset_complete', [sha256(token), await hashPassword(password)]);
  if (!ok) throw badRequest('Reset link is invalid or has expired', 'INVALID_RESET_TOKEN');
}

export async function changePassword(userId: string, currentPassword: string, newPassword: string) {
  const user = await one<DbUser>('fn_user_get_by_id', [userId]);
  if (!user?.passwordHash || !(await verifyPassword(user.passwordHash, currentPassword))) {
    throw unauthorized('Current password is incorrect', 'INVALID_CREDENTIALS');
  }
  await scalar('fn_user_set_password', [userId, await hashPassword(newPassword), true]);
}
