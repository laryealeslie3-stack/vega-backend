import { z } from 'zod';
import { one, rows, scalar } from '../../db/pg';
import { authenticate, authorize, identify } from '../../plugins/auth';
import { bearer, errors, IdParams, offsetOf } from '../../schemas/common';
import { BookingDto, FlowConfigDto, PricingDto, QuoteDto, QuoteResponse, ReviewDto, SlotDto, SlotsDto } from '../../schemas/booking';
import type { AppPlugin } from '../../types/app';
import { notFound } from '../../utils/errors';
import { strictLimit } from '../../plugins/security';
import { stripe } from '../../utils/stripe';
import { settlePayments } from '../payments/service';
import { getSettings, toBooking } from './mapper';
import { computeQuote, describePricing, loadRules, loadVendorRules, taxRateAt, withCoupon, type Place, type Quote, type Selections, type Slug } from './pricing';
import { AppError } from '../../utils/errors';
import { flowOf, loadService, applyService, loadServiceRules, quoteService, servicesNear, type ServiceRow } from './service-pricing';
import { ReviewSummaryDto } from '../../schemas/booking';
import { ApplyCouponBody, AvailabilityQuery, CancelBody, CategoryParams, RescheduleBody, ReviewBody, ReviewsQuery, CategorySlug, CreateBookingBody, MyBookingsQuery, QuoteBody, SlotsQuery, VendorIdParams } from './schemas';

/** The database functions still take the platform fee there was until migration 029 */
const NO_FEE = 0;

/** Customer side of bookings. Prices, slots and vendors are public to browse; placing and viewing bookings needs a customer login. */
export const bookingRoutes: AppPlugin = async (app) => {
  const pub = { tags: ['Bookings'] };
  const priv = { tags: ['Bookings'], security: bearer };

  /** Price of a vendor service for the chosen options */
  const serviceQuote = async (id: string, category: string, selections: Selections, place: Place): Promise<{ service: ServiceRow; quote: Quote }> => {
    const service = await loadService(id);
    const slug = flowOf(service.categoryKey);
    if ((slug ?? 'service') !== category) throw new AppError(400, 'VALIDATION_ERROR', 'This service belongs to another category');
    const [rules, taxRate] = await Promise.all([slug ? loadServiceRules(slug, service) : [], taxRateAt(place, service.vendorId)]);
    return { service, quote: quoteService(service, slug, selections, rules, taxRate) };
  };

  type Vendor = { id: string; rating: number; businessName: string; totalReviews: number };
  type Offer = Vendor & { quote: Quote; serviceId?: string; serviceName?: string };

  /** Computes a price, or null when the vendor switched one of the chosen options off */
  const offered = <T>(price: () => T): T | null => {
    try {
      return price();
    } catch (e) {
      if (e instanceof AppError && e.code === 'OPTION_UNAVAILABLE') return null;
      throw e;
    }
  };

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
    return describePricing(slug, await loadRules(slug));
  });

  app.get('/services/:id/pricing', {
    schema: {
      ...pub,
      summary: "A vendor service's own options and prices",
      description: "Same shape as `GET /pricing/{category}`, with this service's price and only the options its vendor offers. 404 for a service without options (`categoryKey` is null): it has one fixed price.",
      params: IdParams,
      response: { 200: PricingDto, ...errors(400, 404) },
    },
  }, async (req) => {
    const service = await loadService(req.params.id);
    const slug = flowOf(service.categoryKey);
    if (!slug) throw notFound('This service has a fixed price and no options');
    const rules = await loadServiceRules(slug, service);
    return describePricing(slug, rules.filter((r) => r.isEnabled !== false).map(({ isEnabled: _e, platformValue: _p, isCustomized: _c, ...r }) => r));
  });

  // Flow steps configuration for dynamic booking flows
  app.get('/pricing/:category/flow', {
    schema: {
      ...pub,
      summary: 'Booking flow steps configuration for a category',
      description: 'Returns the step configuration for dynamic booking flows. Each step defines which pricing fields to show and how to render them.',
      params: CategoryParams,
      response: { 200: FlowConfigDto, ...errors(400, 404) },
    },
  }, async (req) => {
    const slug = req.params.category as Slug;
    const result = await one<{ categorySlug: string; configSteps: number; totalSteps: number; steps: unknown[] }>('fn_booking_flow_config', [slug]);
    if (!result || result.configSteps === 0) throw notFound('No booking flow configured for this category');
    
    // Get category info
    const rules = await loadRules(slug);
    const base = rules.find(r => r.ruleKey === 'base');
    
    return {
      category: slug,
      categoryId: base?.categoryId,
      categoryName: base?.categoryName,
      configSteps: result.configSteps,
      totalSteps: result.totalSteps,
      steps: result.steps,
    };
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
    const rules = (await loadVendorRules(slug, [req.params.id])).get(req.params.id);
    if (!rules) throw notFound('This service is not available for booking');
    return describePricing(slug, rules);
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

  app.get('/availability', {
    schema: {
      ...pub,
      summary: 'Time slots of a day for a service, or for a category at a location',
      description: 'With `category` a slot is free when at least one vendor offering it at the location is free. A full day comes with the next free slots.',
      querystring: SlotsQuery,
      response: { 200: SlotsDto, ...errors(400, 404) },
    },
  }, async (req) => {
    const { date, serviceId, category, latitude, longitude } = req.query;
    let vendorIds: string[];
    if (serviceId) {
      const service = await loadService(serviceId);
      vendorIds = (await rows<Vendor>('fn_vendors_for_booking', [service.categoryId, null])).some((v) => v.id === service.vendorId) ? [service.vendorId] : [];
    } else {
      const [rule] = await loadRules(category!);
      if (!rule) throw notFound('This service is not available for booking');
      vendorIds = [...new Set((await servicesNear(rule.categoryId, { latitude: latitude!, longitude: longitude! })).map((s) => s.vendorId))];
    }
    const slots = await rows<{ available: boolean }>('fn_availability', [vendorIds, date]);
    const nextAvailable = vendorIds.length === 0 || slots.some((s) => s.available) ? [] : await rows('fn_next_available', [vendorIds, date, 3]);
    return { slots, nextAvailable };
  });

  app.post('/bookings/quote', {
    config: { rateLimit: strictLimit(60) },
    preValidation: identify,
    schema: {
      ...pub,
      summary: 'Price a booking and list the vendors that can do it',
      description:
        'No login needed, so guests can compare prices. The server always computes the price. The sales tax depends on the address: send `location` and its `city` and `state`. `QUOTE_REQUIRED` (400) means the chosen option (e.g. an enterprise office) needs a custom quote. ' +
        'With `serviceId` the quote uses that vendor service and `vendors` holds only its vendor (empty when the vendor is closed or does not offer it in the area). ' +
        'A signed-in customer does not see vendors who blocked them or whom they blocked.',
      body: QuoteBody,
      response: { 200: QuoteResponse, ...errors(400, 404, 409, 429) },
    },
  }, async (req) => {
    const { category, selections, areaId, serviceId, location, scheduledAt } = req.body;
    const busyAt = async (ids: string[]) => {
      if (!scheduledAt || ids.length === 0) return new Set<string>();
      const free = new Set((await rows<{ vendorId: string }>('fn_vendors_free_at', [ids, scheduledAt])).map((r) => r.vendorId));
      return new Set(ids.filter((id) => !free.has(id)));
    };
    const blocked = new Set(req.auth?.role === 'user' ? (await rows<{ vendorId: string }>('fn_blocked_vendors', [req.auth.id])).map((r) => r.vendorId) : []);
    if (serviceId) {
      const { service, quote } = await serviceQuote(serviceId, category, selections as Selections, req.body);
      const inArea = location
        ? await scalar<boolean>('fn_service_near', [service.id, location.latitude, location.longitude])
        : !areaId || service.areaIds.includes(areaId);
      const vendor = inArea && !blocked.has(service.vendorId) ? (await rows<Vendor>('fn_vendors_for_booking', [service.categoryId, location ? null : areaId ?? null])).find((v) => v.id === service.vendorId) : undefined;
      const busy = vendor ? await busyAt([vendor.id]) : null;
      return {
        quote,
        vendors: vendor ? [{ ...vendor, name: vendor.businessName, quote, price: quote.servicePrice, discount: null, badge: null, estimatedArrival: null, isAvailable: !busy!.has(vendor.id), serviceId: service.id, serviceName: service.name }] : [],
      };
    }
    if (category === 'service') throw new AppError(400, 'VALIDATION_ERROR', 'serviceId is required');
    const [rules, taxRate] = await Promise.all([loadRules(category), taxRateAt(req.body, null)]);
    const quote = computeQuote(category, selections as Selections, rules, taxRate);
    const candidates = (await rows<Vendor>('fn_vendors_for_booking', [quote.categoryId, location ? null : areaId ?? null])).filter((v) => !blocked.has(v.id));
    const byVendor = await loadVendorRules(category, candidates.map((v) => v.id));
    let offers: Offer[];
    if (location) {
      // Real services only: each vendor takes part with its best price for the chosen options at this location
      const best = new Map<string, Offer>();
      const vendorById = new Map(candidates.map((v) => [v.id, v]));
      for (const service of await servicesNear(quote.categoryId, location)) {
        const vendor = vendorById.get(service.vendorId);
        const vendorRules = byVendor.get(service.vendorId);
        if (!vendor || !vendorRules) continue;
        const own = offered(() => quoteService(service, category, selections as Selections, applyService(category, vendorRules, service), taxRate));
        const current = best.get(vendor.id);
        if (own && (!current || own.total < current.quote.total)) best.set(vendor.id, { ...vendor, quote: own, serviceId: service.id, serviceName: service.name });
      }
      offers = [...best.values()];
    } else {
      // The place is not known: each vendor with the tax where it works, as in a booking
      const rates = await Promise.all(candidates.map((v) => taxRateAt(req.body, v.id)));
      offers = candidates.flatMap((v, i) => {
        const own = offered(() => computeQuote(category, selections as Selections, byVendor.get(v.id) ?? rules, rates[i]));
        return own ? [{ ...v, quote: own }] : [];
      });
    }
    const busy = await busyAt(offers.map((v) => v.id));
    const vendors = offers
      .sort((a, b) => a.quote.total - b.quote.total || b.rating - a.rating)
      .map((v) => ({ ...v, name: v.businessName, price: v.quote.servicePrice, discount: null as number | null, estimatedArrival: null as string | null, isAvailable: !busy.has(v.id) }));
    // badges come from real data: the best-rated vendor (with reviews) and, when there is a choice, the cheapest
    const best = [...vendors].filter((v) => v.totalReviews > 0).sort((a, b) => b.rating - a.rating)[0];
    const withBadges = vendors.map((v, i) => ({
      ...v,
      badge: v === best ? 'Top Rated' : i === 0 && vendors.length > 1 ? 'Budget Friendly' : null,
    }));
    return { quote, vendors: withBadges };
  });

  /** The price of an order, with its coupon. `key`: the same booking sent again is not a second use of the coupon. */
  const orderQuote = async (
    b: { category: Slug | 'service'; serviceId?: string; vendorId: string; selections: unknown; couponCode?: string }, place: Place, userId: string, key: string | null = null,
  ) => {
    let quote: Quote;
    if (b.serviceId) {
      const r = await serviceQuote(b.serviceId, b.category, b.selections as Selections, place);
      if (r.service.vendorId !== b.vendorId) throw new AppError(400, 'VALIDATION_ERROR', 'This service belongs to another vendor');
      quote = r.quote;
    } else {
      if (b.category === 'service') throw new AppError(400, 'VALIDATION_ERROR', 'serviceId is required');
      const [platformRules, byVendor, taxRate] = await Promise.all([loadRules(b.category), loadVendorRules(b.category, [b.vendorId]), taxRateAt(place, b.vendorId)]);
      // the booking is priced with the chosen vendor's own prices (platform default where it set none)
      quote = computeQuote(b.category, b.selections as Selections, byVendor.get(b.vendorId) ?? platformRules, taxRate);
    }
    if (!b.couponCode) return { quote, promotionId: null };
    const coupon = (await one<{ promotionId: string; code: string; discount: number }>('fn_coupon_check', [
      b.couponCode, userId, quote.categoryId, quote.servicePrice, NO_FEE, key,
    ]))!;
    return { quote: withCoupon(quote, coupon), promotionId: coupon.promotionId };
  };

  // ---- Customer ----
  const customer: AppPlugin = async (c) => {
    c.addHook('preValidation', authenticate);
    c.addHook('preValidation', authorize('user'));

    c.post('/bookings/coupon', {
      config: { rateLimit: strictLimit(20) }, // codes must not be guessable
      schema: {
        ...priv,
        summary: 'The price of a booking with a coupon',
        description: 'Nothing is reserved: send `couponCode` with `POST /bookings` to use it. The message of a 404 / 409 tells the customer why it cannot be used.',
        body: ApplyCouponBody,
        response: { 200: QuoteDto, ...errors(400, 401, 403, 404, 409, 429) },
      },
    }, async (req) => (await orderQuote(req.body, req.body, req.auth!.id)).quote);

    c.post('/bookings', {
      schema: {
        ...priv,
        summary: 'Place a booking',
        description:
          'Status starts as `pending`; the vendor accepts it and assigns a service boy. The price is recomputed on the server. ' +
          'Send an `Idempotency-Key` header to make retries safe. With `paymentMethod: card` it starts as `payment_pending` and is placed once it is paid (`POST /bookings/{id}/pay`). ' +
          'With `serviceId` the booking is for that vendor service: its name and its prices. ' +
          'The sales tax is the one at `address`. Send the `total` the customer saw: 409 when the price is another one by now.',
        body: CreateBookingBody,
        response: { 201: BookingDto, ...errors(400, 401, 403, 404, 409) },
      },
    }, async (req, reply) => {
      const b = req.body;
      if (b.paymentMethod === 'card') stripe(); // says so at once when card payments are not set up
      const key = typeof req.headers['idempotency-key'] === 'string' ? req.headers['idempotency-key'].slice(0, 100) : null;
      const { latitude, longitude } = b.address;
      const place = { city: b.address.city, state: b.address.state, location: latitude !== undefined && longitude !== undefined ? { latitude, longitude } : b.location };
      const [{ quote: q, promotionId }, { timezone }] = await Promise.all([orderQuote(b, place, req.auth!.id, key), getSettings()]);
      if (latitude !== undefined && longitude !== undefined && !(await scalar<boolean>('fn_vendor_covers', [b.vendorId, b.serviceId ?? null, latitude, longitude]))) {
        throw new AppError(409, 'OUTSIDE_SERVICE_AREA', 'This vendor does not serve the selected address. Please choose another address or vendor.');
      }
      const created = await one('fn_booking_create', [
        req.auth!.id, q.categoryId, b.vendorId, q.serviceName, q.serviceDetails, b.scheduledAt,
        JSON.stringify(b.address), latitude ?? null, longitude ?? null, b.instructions ?? null,
        JSON.stringify(b.selections), q.servicePrice, NO_FEE, q.tax, q.total, q.pricingVersion,
        JSON.stringify(q.lines), key, b.serviceId ?? null, b.paymentMethod,
        promotionId, q.discount, q.taxRate, b.total ?? null,
      ]);
      return reply.code(201).send(toBooking(created!, timezone));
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

    c.patch('/bookings/:id/cancel', {
      schema: {
        ...priv,
        summary: 'Cancel my booking',
        description: 'Allowed while the booking is `payment_pending`, `pending` or `confirmed`, not once a service boy is assigned. A card payment is refunded in full.',
        params: IdParams,
        body: CancelBody,
        response: { 200: BookingDto, ...errors(400, 401, 403, 404, 409) },
      },
    }, async (req) => {
      await one('fn_booking_customer_cancel', [req.auth!.id, req.params.id, req.body?.reason ?? null]);
      await settlePayments(req.params.id);
      const [row, s] = await Promise.all([one('fn_booking_get', [req.params.id, req.auth!.id, null, null]), getSettings()]);
      return toBooking(row!, s.timezone);
    });

    c.patch('/bookings/:id/reschedule', {
      schema: {
        ...priv,
        summary: 'Move my booking to another time slot',
        description: 'Allowed while `pending` or `confirmed`. Same slot rules as a new booking (use `GET /vendors/{id}/availability`). A confirmed booking goes back to `pending` so the vendor accepts the new time.',
        params: IdParams,
        body: RescheduleBody,
        response: { 200: BookingDto, ...errors(400, 401, 403, 404, 409) },
      },
    }, async (req) => {
      const [row, s] = await Promise.all([one('fn_booking_reschedule', [req.auth!.id, req.params.id, req.body.scheduledAt]), getSettings()]);
      return toBooking(row!, s.timezone);
    });

    c.post('/bookings/:id/review', {
      schema: {
        ...priv,
        summary: 'Rate a completed booking',
        description: 'One review per booking, after it is `completed`. The booking then carries `rating` and `review`; the vendor and service-boy ratings are updated.',
        params: IdParams,
        body: ReviewBody,
        response: { 201: BookingDto, ...errors(400, 401, 403, 404, 409) },
      },
    }, async (req, reply) => {
      const b = req.body;
      const [row, s] = await Promise.all([one('fn_booking_review_create', [req.auth!.id, req.params.id, b.rating, b.comment ?? b.review ?? null]), getSettings()]);
      return reply.code(201).send(toBooking(row!, s.timezone));
    });
  };
  await app.register(customer);

  // ---- Public: reviews of a vendor ----
  app.get('/vendors/:id/reviews', {
    schema: {
      ...pub,
      summary: "A vendor's reviews",
      description: 'Newest first; `sort=highest|lowest` orders by rating. Customer names are shortened ("Cathy C.").',
      params: VendorIdParams,
      querystring: ReviewsQuery,
      response: { 200: z.array(ReviewDto), ...errors(400, 404) },
    },
  }, async (req) => rows('fn_vendor_reviews', [req.params.id, req.query.sort ?? null, req.query.limit, offsetOf(req.query)]));

  app.get('/vendors/:id/reviews/summary', {
    schema: { ...pub, summary: "Rating average and how many 1-5 star reviews a vendor has", params: VendorIdParams, response: { 200: ReviewSummaryDto, ...errors(400, 404) } },
  }, async (req) => {
    const r = (await one<Record<string, number>>('fn_vendor_review_summary', [req.params.id]))!;
    return { averageRating: r.averageRating, totalReviews: r.totalReviews, ratingBreakdown: { '5': r.five, '4': r.four, '3': r.three, '2': r.two, '1': r.one } };
  });
};
