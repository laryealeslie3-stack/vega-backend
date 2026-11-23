import { z } from 'zod';
import { one, rows } from '../../db/pg';
import { bearer, errors, IdParams, offsetOf } from '../../schemas/common';
import { BookingDto } from '../../schemas/booking';
import type { AppPlugin } from '../../types/app';
import { notFound } from '../../utils/errors';
import { getSettings, toBooking } from '../bookings/mapper';
import { BookingStatusQuery } from '../bookings/schemas';

/** Admin Bookings screen (read-only list: search service / customer, filter by status) */
export const adminBookingRoutes: AppPlugin = async (app) => {
  const base = { tags: ['Admin: Bookings'], security: bearer };

  app.get('/admin/bookings', {
    schema: {
      ...base,
      summary: 'All bookings',
      description: 'Search matches service name, customer name or booking id. Filter by status and/or vendor.',
      querystring: BookingStatusQuery,
      response: { 200: z.array(BookingDto), ...errors(400, 401, 403) },
    },
  }, async (req) => {
    const q = req.query;
    const [list, s] = await Promise.all([rows('fn_admin_bookings', [q.status ?? null, q.search ?? null, q.vendorId ?? null, q.limit, offsetOf(q)]), getSettings()]);
    return list.map((r) => toBooking(r, s.timezone));
  });

  app.get('/admin/bookings/:id', {
    schema: { ...base, summary: 'Booking details', params: IdParams, response: { 200: BookingDto, ...errors(400, 401, 403, 404) } },
  }, async (req) => {
    const [row, s] = await Promise.all([one('fn_booking_get', [req.params.id, null, null, null]), getSettings()]);
    if (!row) throw notFound('Booking not found');
    return toBooking(row, s.timezone);
  });
};
