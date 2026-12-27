import { authenticate } from '../../plugins/auth';
import { strictLimit } from '../../plugins/security';
import { bearer, errors, MessageBody } from '../../schemas/common';
import { SessionDto } from '../../schemas/entities';
import type { AppPlugin } from '../../types/app';
import * as auth from './service';
import { ChangePasswordBody, ForgotBody, GoogleBody, LoginBody, LogoutBody, RefreshBody, RegisterBody, ResetBody } from './schemas';

export const authRoutes: AppPlugin = async (app) => {
  // Stricter limit on credential endpoints
  const limited = { rateLimit: strictLimit(10) };

  app.post('/auth/register', {
    config: limited,
    schema: {
      tags: ['Auth'],
      summary: 'Register a customer account',
      description: 'Creates a customer and returns a session. Vendors register at `POST /vendor/register`.',
      body: RegisterBody,
      response: { 201: SessionDto, ...errors(400, 409, 429) },
    },
  }, async (req, reply) => reply.code(201).send(await auth.register(req.body)));

  app.post('/auth/login', {
    config: limited,
    schema: {
      tags: ['Auth'],
      summary: 'Log in with email and password',
      description: 'The app sends only email + password; the response `user.role` (user | vendor | serviceBoy | admin) tells it which portal to open. `role` is optional; if sent it must match the account.',
      body: LoginBody,
      response: { 200: SessionDto, ...errors(400, 401, 403, 429) },
    },
  }, async (req) => auth.login(req.body));

  app.post('/auth/google', {
    config: limited,
    schema: {
      tags: ['Auth'],
      summary: 'Log in with Google (customers)',
      description: 'Send the Google ID token from the device. Finds or creates a customer account. 503 if Google is not configured on the server.',
      body: GoogleBody,
      response: { 200: SessionDto, ...errors(401, 403, 429, 503) },
    },
  }, async (req) => auth.loginWithGoogle(req.body.idToken));

  app.post('/auth/refresh', {
    config: limited,
    schema: {
      tags: ['Auth'],
      summary: 'Exchange a refresh token for a new session',
      description: 'Refresh tokens rotate on every use. Re-using an old one revokes the whole session.',
      body: RefreshBody,
      response: { 200: SessionDto, ...errors(401, 403, 429) },
    },
  }, async (req) => auth.refresh(req.body.refreshToken));

  app.post('/auth/logout', {
    schema: {
      tags: ['Auth'],
      summary: 'Log out (revokes the refresh-token session)',
      body: LogoutBody,
      response: { 200: MessageBody },
    },
  }, async (req) => {
    await auth.logout(req.body?.refreshToken);
    return { message: 'Logged out' };
  });

  app.post('/auth/forgot-password', {
    config: limited,
    schema: {
      tags: ['Auth'],
      summary: 'Email a customer a password reset code',
      description: 'For customers only. Sends a 6-digit code that works for 10 minutes. Always returns 200, whether or not a customer has this email. At most one code a minute and five an hour are sent.',
      body: ForgotBody,
      response: { 200: MessageBody, ...errors(400, 429) },
    },
  }, async (req) => {
    await auth.forgotPassword(req.body.email);
    return { message: 'If a customer account exists for this email, a reset code has been sent' };
  });

  app.post('/auth/reset-password', {
    config: limited,
    schema: {
      tags: ['Auth'],
      summary: 'Set a new password using the emailed code',
      description: 'A code works once and for at most 5 tries (400 INVALID_RESET_CODE). Signs out all sessions.',
      body: ResetBody,
      response: { 200: MessageBody, ...errors(400, 429) },
    },
  }, async (req) => {
    await auth.resetPassword(req.body.email, req.body.code, req.body.password);
    return { message: 'Password updated' };
  });

  app.post('/auth/change-password', {
    config: limited,
    preValidation: authenticate,
    schema: {
      tags: ['Auth'],
      summary: 'Change password (signs out all sessions)',
      security: bearer,
      body: ChangePasswordBody,
      response: { 200: MessageBody, ...errors(400, 401, 429) },
    },
  }, async (req) => {
    await auth.changePassword(req.auth!.id, req.body.currentPassword, req.body.newPassword);
    return { message: 'Password updated. Please log in again.' };
  });
};
