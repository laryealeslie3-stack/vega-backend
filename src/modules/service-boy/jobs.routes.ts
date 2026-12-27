import { z } from 'zod';
import { one, rows } from '../../db/pg';
import { authenticate, authorize } from '../../plugins/auth';
import { bearer, errors, IdParams, offsetOf, PagingQuery } from '../../schemas/common';
import { JobDto } from '../../schemas/booking';
import type { AppPlugin } from '../../types/app';
import { notFound } from '../../utils/errors';
import { settlePayments } from '../payments/service';
import { getSettings, toJob } from '../bookings/mapper';

const StatusBody = z.object({
  status: z.enum(['on_way', 'arrived', 'in_progress', 'started']).describe('`started` is accepted as an alias of `in_progress`'),
});
const CompleteBody = z.object({
  signature: z.string().max(200000).optional().describe('Customer signature (optional)'),
  notes: z.string().trim().max(2000).optional(),
}).nullish();

/** Service-boy "My Jobs": Active / History tabs, Accept / Decline, progress, complete */
export const serviceBoyJobRoutes: AppPlugin = async (app) => {
  app.addHook('preValidation', authenticate);
  app.addHook('preValidation', authorize('serviceBoy'));
  const base = { tags: ['Service Boy'], security: bearer };
  const job = async (row: unknown) => toJob(row as Record<string, any>, (await getSettings()).timezone);

  app.get('/service-boy/jobs/assigned', {
    schema: {
      ...base,
      summary: 'Active jobs (Active tab)',
      description: 'Statuses assigned ("New"), accepted, on_way, arrived, in_progress.',
      querystring: PagingQuery,
      response: { 200: z.array(JobDto), ...errors(400, 401, 403) },
    },
  }, async (req) => {
    const q = req.query;
    const [list, s] = await Promise.all([rows('fn_service_boy_jobs', [req.auth!.id, 'active', q.limit, offsetOf(q)]), getSettings()]);
    return list.map((r) => toJob(r, s.timezone));
  });

  app.get('/service-boy/jobs/completed', {
    schema: { ...base, summary: 'Finished jobs (History tab: completed and cancelled)', querystring: PagingQuery, response: { 200: z.array(JobDto), ...errors(400, 401, 403) } },
  }, async (req) => {
    const q = req.query;
    const [list, s] = await Promise.all([rows('fn_service_boy_jobs', [req.auth!.id, 'history', q.limit, offsetOf(q)]), getSettings()]);
    return list.map((r) => toJob(r, s.timezone));
  });

  app.get('/service-boy/jobs/:id', {
    schema: { ...base, summary: 'Job details', params: IdParams, response: { 200: JobDto, ...errors(400, 401, 403, 404) } },
  }, async (req) => {
    const row = await one('fn_booking_get', [req.params.id, null, null, req.auth!.id]);
    if (!row) throw notFound('Job not found');
    return job(row);
  });

  app.patch('/service-boy/jobs/:id/accept', {
    schema: { ...base, summary: 'Accept a new job (button: Accept)', params: IdParams, response: { 200: JobDto, ...errors(400, 401, 403, 404, 409) } },
  }, async (req) => job(await one('fn_service_boy_job_accept', [req.auth!.id, req.params.id])));

  app.patch('/service-boy/jobs/:id/decline', {
    schema: {
      ...base,
      summary: 'Decline a new job (button: Decline)',
      description: 'The booking goes back to the vendor as `confirmed` so it can be assigned to someone else.',
      params: IdParams,
      response: { 200: JobDto, ...errors(400, 401, 403, 404, 409) },
    },
  }, async (req) => job(await one('fn_service_boy_job_decline', [req.auth!.id, req.params.id])));

  app.patch('/service-boy/jobs/:id/status', {
    schema: {
      ...base,
      summary: 'Progress the job: on_way → arrived → in_progress',
      description: 'The app has a "Start Navigation" button (on_way); the arrived / start steps have no buttons yet.',
      params: IdParams,
      body: StatusBody,
      response: { 200: JobDto, ...errors(400, 401, 403, 404, 409) },
    },
  }, async (req) => job(await one('fn_service_boy_job_status', [req.auth!.id, req.params.id, req.body.status === 'started' ? 'in_progress' : req.body.status])));

  app.patch('/service-boy/jobs/:id/start', {
    schema: { ...base, summary: 'Start the job (arrived → in_progress)', params: IdParams, response: { 200: JobDto, ...errors(400, 401, 403, 404, 409) } },
  }, async (req) => job(await one('fn_service_boy_job_status', [req.auth!.id, req.params.id, 'in_progress'])));

  app.patch('/service-boy/jobs/:id/complete', {
    schema: { ...base, summary: 'Complete the job (in_progress → completed)', params: IdParams, body: CompleteBody, response: { 200: JobDto, ...errors(400, 401, 403, 404, 409) } },
  }, async (req) => job(await one('fn_service_boy_job_complete', [req.auth!.id, req.params.id, req.body?.signature ?? null, req.body?.notes ?? null])));

  app.patch('/service-boy/jobs/:id/cash-received', {
    schema: { ...base, summary: 'The customer paid this completed job in cash', params: IdParams, response: { 200: JobDto, ...errors(400, 401, 403, 404, 409) } },
  }, async (req) => {
    const row = await one('fn_booking_cash_received', [req.auth!.id, req.params.id, null]);
    await settlePayments(req.params.id); // closes a card payment the customer had left open
    return job(row);
  });
};
