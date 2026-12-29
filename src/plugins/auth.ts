import type { FastifyRequest } from 'fastify';
import jwt from 'jsonwebtoken';
import { env } from '../config/env';
import { one } from '../db/pg';
import { forbidden, unauthorized } from '../utils/errors';

export type Role = 'user' | 'vendor' | 'serviceBoy' | 'admin';

export interface AuthUser {
  id: string;
  role: Role;
}

declare module 'fastify' {
  interface FastifyRequest {
    auth?: AuthUser;
    vendorId?: string;
  }
}

export function signAccessToken(user: AuthUser): string {
  return jwt.sign({ role: user.role }, env.JWT_ACCESS_SECRET, {
    subject: user.id,
    expiresIn: env.ACCESS_TOKEN_TTL as jwt.SignOptions['expiresIn'],
  });
}

export async function authenticate(req: FastifyRequest) {
  const header = req.headers.authorization;
  if (!header?.startsWith('Bearer ')) throw unauthorized('Missing bearer token');
  let payload: jwt.JwtPayload;
  try {
    payload = jwt.verify(header.slice(7), env.JWT_ACCESS_SECRET) as jwt.JwtPayload;
  } catch {
    throw unauthorized('Invalid or expired token', 'TOKEN_EXPIRED');
  }
  const user = await one<{ id: string; role: Role; status: string }>('fn_user_get_by_id', [payload.sub]);
  if (!user || user.status !== 'active') throw unauthorized('Account unavailable');
  req.auth = { id: user.id, role: user.role };
}

/** For public routes that show a signed-in person a little less or more. Never refuses anybody. */
export async function identify(req: FastifyRequest) {
  if (!req.headers.authorization) return;
  try {
    await authenticate(req);
  } catch {
    // a guest, or a token that is too old
  }
}

export const authorize = (...roles: Role[]) =>
  async function (req: FastifyRequest) {
    if (!req.auth) throw unauthorized();
    if (!roles.includes(req.auth.role)) throw forbidden('You do not have access to this resource');
  };
