import { z } from 'zod';
import { one, rows } from '../../db/pg';
import { authenticate, authorize } from '../../plugins/auth';
import { bearer, errors, IdParams, offsetOf } from '../../schemas/common';
import { BookingDto, PricingDto, QuoteResponse, SlotDto } from '../../schemas/booking';
import type { AppPlugin } from '../../types/app';
import { notFound } from '../../utils/errors';
import { getSettings, toBooking } from './mapper';
import { computeQuote, describePricing, loadRules, loadVendorRules, type Selections, type Slug } from './pricing';
import { AppError } from '../../utils/errors';
import { AvailabilityQuery, CategoryParams, CategorySlug, CreateBookingBody, MyBookingsQuery, QuoteBody, VendorIdParams } from './schemas';

/** Customer side of bookings. Prices, slots and vendors are public to browse; placing and viewing bookings needs a customer login. */
export const bookingRoutes: AppPlugin = async (app) => {
  const pub = { tags: ['Bookings'] };
  const priv = { tags: ['Bookings'], security: bearer };

  // ---- Public: what the booking screens render ----
  app.get('/pricing/:category', {
    schema: {
      ...pub,
      summary: 'Options and prices for a booking flow (home | car | office)',
      description: 'Everything the cleaning-type / size / extras screens show, in USD. Send the option `key`s in `selections`.',
      params: CategoryParams,
      response: { 200: PricingDto, ...errors(400, 404) },
    },
  }, async (req) => {
    const slug = req.params.category as Slug;
    const [rules, s] = await Promise.all([loadRules(slug), getSettings()]);
    return describePricing(slug, rules, s.platformFee, s.taxRate);
  });

  app.get('/vendors/:id/pricing/:category', {
    schema: {
      ...pub,
      summary: "A vendor's own options, prices and descriptions for a category",
      description: "The platform defaults with this vendor's overrides applied — for the vendor card / detail after the customer picks a vendor.",
      params: VendorIdParams.extend({ category: CategorySlug }),
      response: { 200: PricingDto, ...errors(400, 404) },
    },
  }, async (req) => {
    const slug = req.params.category as Slug;
    const [byVendor, s] = await Promise.all([loadVendorRules(slug, [req.params.id]), getSettings()]);
    const rules = byVendor.get(req.params.id);
    if (!rules) throw notFound('This service is not available for booking');
    return describePricing(slug, rules, s.platformFee, s.taxRate);
  });

  app.get('/vendors/:id/availability', {
    schema: {
      ...pub,
      summary: 'Time slots of a vendor for a day (schedule screen)',
      description: 'A slot is free while the vendor has fewer bookings in it than active service boys.',
      params: VendorIdParams,
      querystring: AvailabilityQuery,
      response: { 200: z.array(SlotDto), ...errors(400) },
    },
  }, async (req) => rows('fn_vendor_availability', [req.params.id, req.query.date]));

  // ---- Customer ----
  const customer: AppPlugin = async (c) => {
    c.addHook('preValidation', authenticate);
    c.addHook('preValidation', authorize('user'));

    c.post('/bookings/quote', {
      schema: {
        ...priv,
        summary: 'Price a booking and list the vendors that can do it',
        description:
          'The server always computes the price. `QUOTE_REQUIRED` (400) means the chosen option (e.g. an enterprise office) needs a custom quote.',
        body: QuoteBody,
        response: { 200: QuoteResponse, ...errors(400, 401, 403) },
      },
    }, async (req) => {
      const { category, selections, areaId } = req.body;
      const [rules, s] = await Promise.all([loadRules(category), getSettings()]);
      const quote = computeQuote(category, selections as Selections, rules, s.platformFee, s.taxRate);
      const candidates = await rows<{ id: string; rating: number; businessName: string; totalReviews: number }>('fn_vendors_for_booking', [quote.categoryId, areaId ?? null]);
      const byVendor = await loadVendorRules(category, candidates.map((v) => v.id));
      const vendors = candidates
        .map((v) => {
          try {
            return { ...v, quote: computeQuote(category, selections as Selections, byVendor.get(v.id) ?? rules, s.platformFee, s.taxRate) };
          } catch (e) {
            if (e instanceof AppError && e.code === 'OPTION_UNAVAILABLE') return null; // this vendor switched an option off
            throw e;
          }
        })
        .filter((v): v is NonNullable<typeof v> => v !== null)
        .sort((a, b) => a.quote.total - b.quote.total || b.rating - a.rating)
        .map((v) => ({ ...v, name: v.businessName, price: v.quote.servicePrice, discount: null as number | null, estimatedArrival: null as string | null, isAvailable: true }));
      // badges come from real data: the best-rated vendor (with reviews) and, when there is a choice, the cheapest
      const best = [...vendors].filter((v) => v.totalReviews > 0).sort((a, b) => b.rating - a.rating)[0];
      const withBadges = vendors.map((v, i) => ({
        ...v,
        badge: v === best ? 'Top Rated' : i === 0 && vendors.length > 1 ? 'Budget Friendly' : null,
      }));
      return { quote, vendors: withBadges };
    });

    c.post('/bookings', {
      schema: {
        ...priv,
        summary: 'Place a booking',
        description:
          'Status starts as `pending`; the vendor accepts it and assigns a service boy. The price is recomputed on the server. ' +
          'Send an `Idempotency-Key` header to make retries safe. Payment is not part of this step yet.',
        body: CreateBookingBody,
        response: { 201: BookingDto, ...errors(400, 401, 403, 409) },
      },
    }, async (req, reply) => {
      const b = req.body;
      const [platformRules, s, byVendor] = await Promise.all([loadRules(b.category), getSettings(), loadVendorRules(b.category, [b.vendorId])]);
      // the booking is priced with the chosen vendor's own prices (platform default where it set none)
      const q = computeQuote(b.category, b.selections as Selections, byVendor.get(b.vendorId) ?? platformRules, s.platformFee, s.taxRate);
      const key = req.headers['idempotency-key'];
      const created = await one('fn_booking_create', [
        req.auth!.id, q.categoryId, b.vendorId, q.serviceName, q.serviceDetails, b.scheduledAt,
        JSON.stringify(b.address), b.address.latitude ?? null, b.address.longitude ?? null, b.instructions ?? null,
        JSON.stringify(b.selections), q.servicePrice, q.platformFee, q.tax, q.total, q.pricingVersion,
        JSON.stringify(q.lines), typeof key === 'string' ? key.slice(0, 100) : null,
      ]);
      return reply.code(201).send(toBooking(created!, s.timezone));
    });

    c.get('/bookings', {
      schema: { ...priv, summary: 'My bookings (Upcoming / Previous tabs)', querystring: MyBookingsQuery, response: { 200: z.array(BookingDto), ...errors(400, 401, 403) } },
    }, async (req) => {
      const q = req.query;
      const [list, s] = await Promise.all([rows('fn_user_bookings', [req.auth!.id, q.tab ?? null, q.limit, offsetOf(q)]), getSettings()]);
      return list.map((r) => toBooking(r, s.timezone));
    });

    c.get('/bookings/:id', {
      schema: { ...priv, summary: 'Booking details', params: IdParams, response: { 200: BookingDto, ...errors(400, 401, 403, 404) } },
    }, async (req) => {
      const [row, s] = await Promise.all([one('fn_booking_get', [req.params.id, req.auth!.id, null, null]), getSettings()]);
      if (!row) throw notFound('Booking not found');
      return toBooking(row, s.timezone);
    });
  };
  await app.register(customer);
};
