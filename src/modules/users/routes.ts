import { z } from 'zod';
import { one, scalar } from '../../db/pg';
import { authenticate } from '../../plugins/auth';
import { strictLimit } from '../../plugins/security';
import { bearer, errors, MessageBody } from '../../schemas/common';
import { UserDto } from '../../schemas/entities';
import type { AppPlugin } from '../../types/app';
import { notFound } from '../../utils/errors';
import { deleteAccount, serializeUser, type DbUser } from '../auth/service';

const UpdateBody = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  phone: z.string().trim().min(5).max(20).optional(),
  avatar: z.string().url().optional(),
});
const PrefsBody = z.object({
  push: z.boolean().optional(),
  sms: z.boolean().optional(),
  email: z.boolean().optional(),
  language: z.string().min(2).max(10).optional(),
});
const DeviceBody = z.object({
  token: z.string().max(200).regex(/^Expo(nent)?PushToken\[[^\]]+\]$/, 'Not an Expo push token').describe('Expo push token'),
  platform: z.enum(['ios', 'android', 'web']).optional(),
});
const MeDto = z.object({ user: UserDto });

export const userRoutes: AppPlugin = async (app) => {
  app.addHook('preValidation', authenticate);
  const base = { tags: ['Me'], security: bearer };

  app.get('/me', {
    schema: { ...base, summary: 'Current user', response: { 200: MeDto, ...errors(401, 404) } },
  }, async (req) => {
    const user = await one<DbUser>('fn_user_get_by_id', [req.auth!.id]);
    if (!user) throw notFound('User not found');
    return { user: serializeUser(user) };
  });

  app.put('/me', {
    schema: { ...base, summary: 'Update profile', body: UpdateBody, response: { 200: MeDto, ...errors(400, 401, 404) } },
  }, async (req) => {
    const { name, phone, avatar } = req.body;
    const user = await one<DbUser>('fn_user_update_profile', [req.auth!.id, name ?? null, phone ?? null, avatar ?? null]);
    if (!user) throw notFound('User not found');
    return { user: serializeUser(user) };
  });

  app.post('/me/delete', {
    config: { rateLimit: strictLimit(10) },
    schema: {
      ...base,
      summary: 'Delete my account for good',
      description:
        'Customers, vendors (with the accounts of their team) and service boys. Removes the name, contact details, addresses, messages, pictures and all sessions. ' +
        'Past bookings and payments stay without the person. 400 WRONG_PASSWORD; 409 while there are open or unpaid bookings, the message says what to do.',
      body: z.object({ password: z.string().max(200).optional().describe('Needed when the account has a password') }),
      response: { 200: MessageBody, ...errors(400, 401, 403, 409, 429) },
    },
  }, async (req) => {
    await deleteAccount(req.auth!.id, req.body.password);
    return { message: 'Your account was deleted' };
  });

  app.put('/me/preferences', {
    schema: {
      ...base,
      summary: 'Update notification preferences',
      body: PrefsBody,
      response: { 200: z.object({ preferences: z.record(z.string(), z.unknown()) }), ...errors(400, 401, 404) },
    },
  }, async (req) => {
    const user = await one<DbUser>('fn_user_update_preferences', [req.auth!.id, JSON.stringify(req.body)]);
    if (!user) throw notFound('User not found');
    return { preferences: user.preferences };
  });

  app.post('/me/device-tokens', {
    schema: { ...base, summary: 'Register a push-notification device token', body: DeviceBody, response: { 200: MessageBody, ...errors(400, 401) } },
  }, async (req) => {
    await scalar('fn_device_token_upsert', [req.auth!.id, req.body.token, req.body.platform ?? null]);
    return { message: 'Device registered' };
  });

  app.post('/me/device-tokens/remove', {
    schema: { ...base, summary: 'Stop push notifications on this device (when logging out)', body: DeviceBody.pick({ token: true }), response: { 200: MessageBody, ...errors(400, 401) } },
  }, async (req) => {
    await scalar('fn_device_token_remove', [req.auth!.id, req.body.token]);
    return { message: 'Device removed' };
  });
};
