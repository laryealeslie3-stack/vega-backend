import { z } from 'zod';
import { one, rows, scalar } from '../../db/pg';
import { authenticate } from '../../plugins/auth';
import { strictLimit } from '../../plugins/security';
import { bearer, errors, IdParams, MessageBody, offsetOf, PagingQuery, uuid } from '../../schemas/common';
import { Role } from '../../schemas/entities';
import type { AppPlugin } from '../../types/app';

const ReportBody = z
  .object({
    bookingId: uuid.optional().describe('About the chat, the people or the work of this booking'),
    reviewId: uuid.optional().describe('About a review'),
    reason: z.string().trim().min(1, 'Please choose a reason').max(100),
    details: z.string().trim().max(1000).optional(),
  })
  .refine((b) => !!b.bookingId !== !!b.reviewId, { message: 'Send bookingId or reviewId' });

const ReportDto = z.object({
  id: uuid,
  status: z.enum(['open', 'closed']),
  reason: z.string(),
  details: z.string().nullable(),
  createdAt: z.string(),
  reporterName: z.string(),
  reporterRole: Role,
  againstId: uuid.nullable(),
  againstName: z.string().nullable(),
  againstRole: Role.nullable(),
  againstStatus: z.enum(['active', 'inactive', 'suspended']).nullable(),
  againstDeleted: z.boolean().describe('The account was deleted by its owner'),
  againstVendorId: uuid.nullable(),
  bookingId: uuid.nullable(),
  bookingCode: z.string().nullable(),
  serviceName: z.string().nullable(),
  reviewId: uuid.nullable(),
  reviewRating: z.number().nullable(),
  reviewText: z.string().nullable(),
  answer: z.string().nullable(),
  closedAt: z.string().nullable(),
});

/** "Report" in the chat, on a booking and on a review. Apple and Google ask for it, and for an answer within 24 hours. */
export const reportRoutes: AppPlugin = async (app) => {
  app.post('/reports', {
    preValidation: authenticate,
    config: { rateLimit: strictLimit(10) },
    schema: {
      tags: ['Reports'],
      security: bearer,
      summary: 'Report a chat, a booking or a review',
      description: 'The admins get a notification. 404 for a booking the person has no part in; 409 when the same thing is already reported.',
      body: ReportBody,
      response: { 201: MessageBody, ...errors(400, 401, 404, 409, 429) },
    },
  }, async (req, reply) => {
    const b = req.body;
    await scalar('fn_report_create', [req.auth!.id, b.bookingId ?? null, b.reviewId ?? null, b.reason, b.details ?? null]);
    return reply.code(201).send({ message: 'Thank you. We look at every report within 24 hours.' });
  });
};

export const adminReportRoutes: AppPlugin = async (app) => {
  const base = { tags: ['Admin: Reports'], security: bearer };

  app.get('/admin/reports', {
    schema: {
      ...base,
      summary: 'Reports of customers, vendors and service boys',
      description: 'The open one that waits longest comes first; closed ones the newest first.',
      querystring: PagingQuery.extend({ status: z.enum(['open', 'closed']).optional() }),
      response: { 200: z.array(ReportDto), ...errors(400, 401, 403) },
    },
  }, async (req) => rows('fn_admin_reports', [req.query.status ?? null, req.query.limit, offsetOf(req.query)]));

  app.patch('/admin/reports/:id/close', {
    schema: {
      ...base,
      summary: 'Close a report',
      description: 'The person who reported it gets a notification with the answer. `removeReview` takes the text of the reported review away; its stars stay.',
      params: IdParams,
      body: z.object({ answer: z.string().trim().max(500).optional(), removeReview: z.boolean().optional() }),
      response: { 200: ReportDto, ...errors(400, 401, 403, 404, 409) },
    },
  }, async (req) => one('fn_admin_report_close', [req.auth!.id, req.params.id, req.body.answer ?? null, req.body.removeReview ?? false]));
};
