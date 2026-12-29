import { z } from 'zod';
import { one, rows } from '../../db/pg';
import { bearer, errors, IdParams, offsetOf, PagingQuery } from '../../schemas/common';
import type { AppPlugin } from '../../types/app';
import { notFound } from '../../utils/errors';
import { QuoteRequestDto } from '../customer/routes';

const Status = z.enum(['new', 'contacted', 'closed']);

/** Enterprise office quote requests, so the team can contact the customer within 24 hours */
export const adminQuoteRequestRoutes: AppPlugin = async (app) => {
  app.get('/admin/quote-requests', {
    schema: {
      tags: ['Admin: Bookings'],
      security: bearer,
      summary: 'Enterprise office quote requests (newest first)',
      querystring: PagingQuery.extend({ status: Status.optional() }),
      response: { 200: z.array(QuoteRequestDto), ...errors(400, 401, 403) },
    },
  }, async (req) => rows('fn_admin_quote_requests', [req.query.status ?? null, req.query.limit, offsetOf(req.query)]));

  app.patch('/admin/quote-requests/:id/status', {
    schema: {
      tags: ['Admin: Bookings'],
      security: bearer,
      summary: 'Mark a quote request as new, contacted or closed',
      params: IdParams,
      body: z.object({ status: Status }),
      response: { 200: QuoteRequestDto, ...errors(400, 401, 403, 404) },
    },
  }, async (req) => {
    const row = await one('fn_admin_quote_request_set_status', [req.params.id, req.auth!.id, req.body.status]);
    if (!row) throw notFound('Quote request not found');
    return row;
  });
};
