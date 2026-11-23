import { z } from 'zod';
import { rows } from '../../db/pg';
import { bearer, errors, offsetOf, PagingQuery } from '../../schemas/common';
import type { AppPlugin } from '../../types/app';
import { QuoteRequestDto } from '../customer/routes';

/** Enterprise office quote requests, so the team can contact the customer within 24 hours */
export const adminQuoteRequestRoutes: AppPlugin = async (app) => {
  app.get('/admin/quote-requests', {
    schema: {
      tags: ['Admin: Bookings'],
      security: bearer,
      summary: 'Enterprise office quote requests (newest first)',
      querystring: PagingQuery.extend({ status: z.enum(['new', 'contacted', 'closed']).optional() }),
      response: { 200: z.array(QuoteRequestDto), ...errors(400, 401, 403) },
    },
  }, async (req) => rows('fn_admin_quote_requests', [req.query.status ?? null, req.query.limit, offsetOf(req.query)]));
};
