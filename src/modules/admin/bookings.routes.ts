import { z } from 'zod';
import { one, rows } from '../../db/pg';
import { bearer, errors, IdParams, offsetOf, uuid } from '../../schemas/common';
import { BookingCountsDto, BookingDto } from '../../schemas/booking';
import { ReasonBody } from './schemas';
import type { AppPlugin } from '../../types/app';
import { notFound } from '../../utils/errors';
import { settlePayments } from '../payments/service';
import { getSettings, toBooking } from '../bookings/mapper';
import { BookingStatusQuery } from '../bookings/schemas';

const NotesBody = z.object({ notes: z.string().trim().max(500).optional() }).nullish();
const ReassignBody = z.object({
  vendorId: uuid.optional().describe('Move the booking to this vendor'),
  serviceBoyId: uuid.optional().describe('Give the booking to this service boy (same vendor)'),
  notes: z.string().trim().max(500).optional(),
});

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

  app.get('/admin/bookings/counts', {
    schema: { ...base, summary: 'Booking counts per status (filter chips)', response: { 200: BookingCountsDto, ...errors(401, 403) } },
  }, async () => {
    const list = await rows<{ status: string; total: number }>('fn_admin_booking_counts');
    const counts: Record<string, number> = { all: 0 };
    for (const r of list) { counts[r.status] = r.total; counts.all += r.total; }
    return counts;
  });

  const act = (summary: string, description: string, path: string, body: z.ZodType) => ({
    path, schema: { ...base, summary, description, params: IdParams, body, response: { 200: BookingDto, ...errors(400, 401, 403, 404, 409) } },
  });

  const cancel = act('Cancel a booking (admin)', 'Any booking that is not completed or cancelled. A reason is required. A card payment is refunded in full.', '/admin/bookings/:id/cancel', ReasonBody);
  app.patch(cancel.path, { schema: cancel.schema }, async (req) => {
    const { id } = req.params as { id: string };
    await one('fn_admin_booking_cancel', [req.auth!.id, id, (req.body as { reason: string }).reason]);
    await settlePayments(id);
    const [row, s] = await Promise.all([one('fn_booking_get', [id, null, null, null]), getSettings()]);
    return toBooking(row!, s.timezone);
  });

  const complete = act('Mark a booking completed (admin)', 'From confirmed / assigned / on_way / arrived / in_progress. Counts as a completed job for the service boy.', '/admin/bookings/:id/complete', NotesBody);
  app.patch(complete.path, { schema: complete.schema }, async (req) => {
    const [row, s] = await Promise.all([one('fn_admin_booking_complete', [req.auth!.id, (req.params as { id: string }).id, (req.body as { notes?: string } | null)?.notes ?? null]), getSettings()]);
    return toBooking(row!, s.timezone);
  });

  const reassign = act(
    'Reassign a booking to another service boy or vendor (admin)',
    'Send `serviceBoyId` to give a confirmed / assigned booking to another service boy of the same vendor, or `vendorId` to move it to another vendor (it returns to pending for that vendor to accept).',
    '/admin/bookings/:id/reassign', ReassignBody,
  );
  app.patch(reassign.path, { schema: reassign.schema }, async (req) => {
    const b = req.body as z.infer<typeof ReassignBody>;
    const [row, s] = await Promise.all([one('fn_admin_booking_reassign', [req.auth!.id, (req.params as { id: string }).id, b.vendorId ?? null, b.serviceBoyId ?? null, b.notes ?? null]), getSettings()]);
    return toBooking(row!, s.timezone);
  });

  const restart = act('Restart a booking (admin)', 'Cancelled or in-flight bookings go back to pending (service boy cleared). Completed bookings cannot be restarted and the time must still be in the future.', '/admin/bookings/:id/restart', NotesBody);
  app.patch(restart.path, { schema: restart.schema }, async (req) => {
    const [row, s] = await Promise.all([one('fn_admin_booking_restart', [req.auth!.id, (req.params as { id: string }).id, (req.body as { notes?: string } | null)?.notes ?? null]), getSettings()]);
    return toBooking(row!, s.timezone);
  });

  app.get('/admin/bookings/:id', {
    schema: { ...base, summary: 'Booking details', params: IdParams, response: { 200: BookingDto, ...errors(400, 401, 403, 404) } },
  }, async (req) => {
    const [row, s] = await Promise.all([one('fn_booking_get', [req.params.id, null, null, null]), getSettings()]);
    if (!row) throw notFound('Booking not found');
    return toBooking(row, s.timezone);
  });
};
