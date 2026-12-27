import { z } from 'zod';
import { one, rows } from '../../db/pg';
import { bearer, errors, IdParams, offsetOf, PagingQuery, uuid } from '../../schemas/common';
import { AssignableBoyDto, BookingCountsDto, BookingDto } from '../../schemas/booking';
import { StatusFilter } from '../bookings/schemas';
import type { AppPlugin } from '../../types/app';
import { notFound } from '../../utils/errors';
import { getSettings, toBooking } from '../bookings/mapper';
import { settlePayments } from '../payments/service';
import { vendorGuard } from './guard';

const ListQuery = PagingQuery.extend({ status: StatusFilter.optional() });
const RejectBody = z.object({ reason: z.string().trim().max(500).optional().describe('Optional — the Bookings screen has no reason box yet') }).nullish();
const AssignBody = z.object({ serviceBoyId: uuid });

/** Vendor Bookings screen: list with filter counts, Accept / Reject, Assign service boy */
export const vendorBookingRoutes: AppPlugin = async (app) => {
  for (const hook of vendorGuard) app.addHook('preValidation', hook);
  const base = { tags: ['Vendor: Bookings'], security: bearer };
  const book = async (row: unknown) => toBooking(row as Record<string, any>, (await getSettings()).timezone);

  app.get('/vendor/bookings', {
    schema: { ...base, summary: 'My bookings (optionally by status)', querystring: ListQuery, response: { 200: z.array(BookingDto), ...errors(400, 401, 403) } },
  }, async (req) => {
    const q = req.query;
    const [list, s] = await Promise.all([rows('fn_vendor_bookings', [req.vendorId, q.status ?? null, q.limit, offsetOf(q)]), getSettings()]);
    return list.map((r) => toBooking(r, s.timezone));
  });

  app.get('/vendor/bookings/counts', {
    schema: { ...base, summary: 'Counts for the filter chips (All / Pending / Confirmed / ...)', response: { 200: BookingCountsDto, ...errors(401, 403) } },
  }, async (req) => {
    const list = await rows<{ status: string; total: number }>('fn_vendor_booking_counts', [req.vendorId]);
    const counts: Record<string, number> = { all: 0, pending: 0, confirmed: 0, assigned: 0, on_way: 0, arrived: 0, in_progress: 0, completed: 0, cancelled: 0 };
    for (const r of list) {
      counts[r.status] = r.total;
      counts.all += r.total;
    }
    return counts;
  });

  app.get('/vendor/bookings/:id', {
    schema: { ...base, summary: 'Booking details', params: IdParams, response: { 200: BookingDto, ...errors(400, 401, 403, 404) } },
  }, async (req) => {
    const row = await one('fn_booking_get', [req.params.id, null, req.vendorId, null]);
    if (!row) throw notFound('Booking not found');
    return book(row);
  });

  app.get('/vendor/bookings/:id/assignable-service-boys', {
    schema: {
      ...base,
      summary: 'Service boys for the Assign dialog, marked available or busy',
      description: 'Busy = already on an active job at the same time. Those with `isOnline: false` cannot be assigned (409). Inactive service boys are not listed.',
      params: IdParams,
      response: { 200: z.array(AssignableBoyDto), ...errors(400, 401, 403, 404) },
    },
  }, async (req) => (await rows<{ availability: string }>('fn_vendor_assignable_boys', [req.vendorId, req.params.id])).map((b) => ({ ...b, isBusy: b.availability === 'busy' })));

  app.patch('/vendor/bookings/:id/accept', {
    schema: { ...base, summary: 'Accept a pending booking (pending → confirmed)', params: IdParams, response: { 200: BookingDto, ...errors(400, 401, 403, 404, 409) } },
  }, async (req) => book(await one('fn_vendor_booking_accept', [req.vendorId, req.params.id, req.auth!.id])));

  app.patch('/vendor/bookings/:id/reject', {
    schema: {
      ...base,
      summary: 'Reject a pending booking',
      description: 'The booking becomes `cancelled` (cancelledBy = vendor). A card payment is refunded in full. The app has no separate "rejected" status.',
      params: IdParams,
      body: RejectBody,
      response: { 200: BookingDto, ...errors(400, 401, 403, 404, 409) },
    },
  }, async (req) => {
    await one('fn_vendor_booking_reject', [req.vendorId, req.params.id, req.auth!.id, req.body?.reason ?? null]);
    await settlePayments(req.params.id);
    return book(await one('fn_booking_get', [req.params.id, null, req.vendorId, null]));
  });

  app.patch('/vendor/bookings/:id/cash-received', {
    schema: {
      ...base,
      summary: 'The customer paid this completed booking in cash',
      params: IdParams,
      response: { 200: BookingDto, ...errors(400, 401, 403, 404, 409) },
    },
  }, async (req) => {
    const row = await one('fn_booking_cash_received', [req.auth!.id, req.params.id, req.vendorId]);
    await settlePayments(req.params.id); // closes a card payment the customer had left open
    return book(row);
  });

  app.patch('/vendor/bookings/:id/assign', {
    schema: {
      ...base,
      summary: 'Assign a service boy (confirmed → assigned)',
      description: 'The service boy must belong to this vendor, be active and not busy at that time.',
      params: IdParams,
      body: AssignBody,
      response: { 200: BookingDto, ...errors(400, 401, 403, 404, 409) },
    },
  }, async (req) => book(await one('fn_vendor_booking_assign', [req.vendorId, req.params.id, req.auth!.id, req.body.serviceBoyId])));
};
