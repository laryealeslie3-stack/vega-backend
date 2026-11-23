import { z } from 'zod';
import { one, rows, scalar } from '../../db/pg';
import { authenticate, authorize } from '../../plugins/auth';
import { bearer, errors, MessageBody } from '../../schemas/common';
import { ServiceBoyDto } from '../../schemas/entities';
import type { AppPlugin } from '../../types/app';
import { toServiceBoy } from '../../utils/http';
import { getSettings } from '../bookings/mapper';
import { ReviewDto } from '../../schemas/booking';
import { ReviewsQuery } from '../bookings/schemas';
import { offsetOf } from '../../schemas/common';

const ProfileBody = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  phone: z.string().trim().min(5).max(20).optional(),
  avatar: z.string().url().optional(),
});
const StatusBody = z.object({ isOnline: z.boolean() });
const LocationBody = z.object({
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
});

const StatsDto = z.object({
  totalJobs: z.number().describe('All jobs assigned to me, except cancelled'),
  completedJobs: z.number(),
  pendingJobs: z.number().describe('New jobs waiting for me to accept'),
  todayJobs: z.number().describe('Scheduled today, not cancelled'),
  averageRating: z.number(),
  totalReviews: z.number(),
  onTimeRate: z.number().nullable().describe('Not defined by the app yet, so always null'),
  todayCompleted: z.number().describe('Jobs I completed today'),
  weekJobs: z.number().describe('Jobs completed in the last 7 days'),
  monthJobs: z.number().describe('Jobs completed this calendar month'),
});

/** Service-boy portal (role = serviceBoy). Jobs, earnings and stats arrive with the bookings module. */
export const serviceBoyRoutes: AppPlugin = async (app) => {
  app.addHook('preValidation', authenticate);
  app.addHook('preValidation', authorize('serviceBoy'));
  const base = { tags: ['Service Boy'], security: bearer };

  app.get('/service-boy/reviews', {
    schema: { ...base, summary: 'Reviews customers left for my jobs', querystring: ReviewsQuery, response: { 200: z.array(ReviewDto), ...errors(400, 401, 403) } },
  }, async (req) => rows('fn_service_boy_reviews', [req.auth!.id, req.query.limit, offsetOf(req.query)]));

  app.get('/service-boy/stats', {
    schema: { ...base, summary: 'Home screen stats', response: { 200: StatsDto, ...errors(401, 403, 404) } },
  }, async (req) => {
    const [stats, extra] = await Promise.all([one('fn_service_boy_stats', [req.auth!.id]), getSettings().then((s) => one('fn_service_boy_extra_stats', [req.auth!.id, s.timezone]))]);
    return { ...stats, ...extra, onTimeRate: null };
  });

  app.get('/service-boy/profile', {
    schema: { ...base, summary: 'My profile (Profile screen)', response: { 200: ServiceBoyDto, ...errors(401, 403, 404) } },
  }, async (req) => {
    const boy = await one('fn_service_boy_get_by_user', [req.auth!.id]);
    return toServiceBoy(boy);
  });

  app.put('/service-boy/profile', {
    schema: { ...base, summary: 'Edit my profile', body: ProfileBody, response: { 200: ServiceBoyDto, ...errors(400, 401, 403, 404) } },
  }, async (req) => {
    const b = req.body;
    return toServiceBoy(await one('fn_service_boy_update_profile', [req.auth!.id, b.name ?? null, b.phone ?? null, b.avatar ?? null]));
  });

  app.patch('/service-boy/status', {
    schema: {
      ...base,
      summary: 'Go online / offline (Home screen switch)',
      body: StatusBody,
      response: { 200: ServiceBoyDto, ...errors(400, 401, 403, 404) },
    },
  }, async (req) => toServiceBoy(await one('fn_service_boy_set_online', [req.auth!.id, req.body.isOnline])));

  app.post('/service-boy/location', {
    schema: {
      ...base,
      summary: 'Send the device location',
      description: 'Used for distances shown on jobs and for admin / vendor tracking. Send while online.',
      body: LocationBody,
      response: { 200: MessageBody, ...errors(400, 401, 403, 404) },
    },
  }, async (req) => {
    await scalar('fn_service_boy_update_location', [req.auth!.id, req.body.latitude, req.body.longitude]);
    return { message: 'Location updated' };
  });
};
