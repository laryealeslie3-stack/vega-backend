import { z } from 'zod';
import { one, rows, scalar } from '../../db/pg';
import { authenticate, authorize } from '../../plugins/auth';
import { bearer, errors, IdParams, MessageBody, offsetOf, PagingQuery, uuid } from '../../schemas/common';
import { VendorPublicDto } from '../../schemas/entities';
import type { AppPlugin } from '../../types/app';
import { notFound } from '../../utils/errors';
import { withCoordinates } from '../../utils/http';

// ---------- schemas ----------
const CustomerStatsDto = z.object({
  totalBookings: z.number(), activeBookings: z.number(), completedBookings: z.number(), cancelledBookings: z.number(),
  favoriteVendors: z.number(), reviewsGiven: z.number(),
});
const iso = z.string().describe('ISO 8601 timestamp');
const nstr = z.string().nullable();

const LocationBody = z.object({
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
});
const LocationDto = z.object({
  latitude: z.number(),
  longitude: z.number(),
  updatedAt: iso,
  area: z.object({ id: uuid, name: z.string(), city: z.string(), state: z.string(), distanceKm: z.number(), distanceMiles: z.number() }).nullable()
    .describe('The active service area whose radius covers this point (use its id as `areaId` in a quote); null if none'),
});

const AddressFields = {
  label: z.string().trim().min(1).max(40).describe('Home / Work / Other (or anything)'),
  address: z.string().trim().min(1, 'Please enter the address').max(300),
  landmark: z.string().trim().max(150).optional(),
  city: z.string().trim().max(80).optional(),
  state: z.string().trim().max(80).optional(),
  pincode: z.string().trim().max(12).optional(),
  coordinates: z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) }).optional(),
  isDefault: z.boolean().optional(),
};
const AddressCreate = z.object({ ...AddressFields, label: AddressFields.label.default('Home') });
const AddressUpdate = z.object(AddressFields).partial();
const AddressDto = z.object({
  id: uuid, label: z.string(), address: z.string(), landmark: nstr, city: nstr, state: nstr, pincode: nstr,
  coordinates: z.object({ lat: z.number(), lng: z.number() }).optional(), isDefault: z.boolean(), createdAt: iso,
});

const QuoteRequestBody = z.object({
  approxSquareFootage: z.string().trim().max(60).optional().describe('Free text, e.g. "25,000 sq ft"'),
  floors: z.number().int().positive().max(500).optional(),
  restrooms: z.number().int().min(0).max(1000).optional(),
  specialRequirements: z.string().trim().max(1000).optional().describe('Kitchen facilities, server rooms, medical areas, ...'),
  contactMethod: z.enum(['phone', 'email']).default('phone').describe('Preferred contact method'),
  category: z.enum(['office', 'home']).default('office').describe('office = enterprise office; home = over 10,000 sq. ft.'),
});
export const QuoteRequestDto = z.object({
  id: uuid, customerName: z.string(), customerEmail: z.string(), customerPhone: nstr, categoryName: nstr,
  approxSquareFootage: nstr, floors: z.number().nullable(), restrooms: z.number().nullable(), specialRequirements: nstr,
  contactMethod: z.enum(['phone', 'email']), status: z.enum(['new', 'contacted', 'closed']), createdAt: iso,
});

// ---------- mappers ----------
const toLocation = async (loc: Record<string, any> | null) => {
  if (!loc) throw notFound('No location saved yet');
  const area = await one<Record<string, any>>('fn_area_for_point', [loc.latitude, loc.longitude]);
  return {
    latitude: Number(loc.latitude),
    longitude: Number(loc.longitude),
    updatedAt: loc.updatedAt,
    area: area ? { id: area.areaId, name: area.areaName, city: area.city, state: area.state, distanceKm: Number(area.distanceKm), distanceMiles: Math.round((Number(area.distanceKm) / 1.609344) * 100) / 100 } : null,
  };
};
const toAddress = (row: Record<string, any> | null) => {
  const { userId: _u, ...rest } = withCoordinates(row) as Record<string, any>;
  return rest;
};

/** Customer portal extras: saved location, saved addresses, enterprise office quote requests */
export const customerRoutes: AppPlugin = async (app) => {
  app.addHook('preValidation', authenticate);
  app.addHook('preValidation', authorize('user'));
  const base = { tags: ['Customer'], security: bearer };

  // ---- Location (the "Enable Location" screen) ----
  app.put('/me/location', {
    schema: {
      ...base,
      summary: 'Save the device location (after the permission is granted)',
      body: LocationBody,
      response: { 200: LocationDto, ...errors(400, 401, 403) },
    },
  }, async (req) => toLocation(await one('fn_user_set_location', [req.auth!.id, req.body.latitude, req.body.longitude])));

  app.get('/me/location', {
    schema: { ...base, summary: 'The saved location and the service area it falls in', response: { 200: LocationDto, ...errors(401, 403, 404) } },
  }, async (req) => toLocation(await one('fn_user_get_location', [req.auth!.id])));

  // ---- Saved addresses (Profile → Saved Addresses) ----
  app.get('/me/addresses', {
    schema: { ...base, summary: 'My saved addresses (default first)', response: { 200: z.array(AddressDto), ...errors(401, 403) } },
  }, async (req) => (await rows('fn_addresses', [req.auth!.id])).map(toAddress));

  app.post('/me/addresses', {
    schema: {
      ...base,
      summary: 'Add an address',
      description: 'The first address becomes the default. Setting `isDefault` clears the default on the others.',
      body: AddressCreate,
      response: { 201: AddressDto, ...errors(400, 401, 403) },
    },
  }, async (req, reply) => {
    const b = req.body;
    const row = await one('fn_address_create', [
      req.auth!.id, b.label, b.address, b.landmark ?? null, b.city ?? null, b.state ?? null, b.pincode ?? null,
      b.coordinates?.lat ?? null, b.coordinates?.lng ?? null, b.isDefault ?? null,
    ]);
    return reply.code(201).send(toAddress(row));
  });

  app.put('/me/addresses/:id', {
    schema: { ...base, summary: 'Edit an address (or make it the default)', params: IdParams, body: AddressUpdate, response: { 200: AddressDto, ...errors(400, 401, 403, 404) } },
  }, async (req) => {
    const b = req.body;
    return toAddress(await one('fn_address_update', [
      req.auth!.id, req.params.id, b.label ?? null, b.address ?? null, b.landmark ?? null, b.city ?? null, b.state ?? null,
      b.pincode ?? null, b.coordinates?.lat ?? null, b.coordinates?.lng ?? null, b.isDefault ?? null,
    ]));
  });

  app.delete('/me/addresses/:id', {
    schema: {
      ...base,
      summary: 'Delete an address',
      description: 'Deleting the default promotes the most recently added remaining address.',
      params: IdParams,
      response: { 200: MessageBody, ...errors(400, 401, 403, 404) },
    },
  }, async (req) => {
    await scalar('fn_address_delete', [req.auth!.id, req.params.id]);
    return { message: 'Address deleted' };
  });

  // ---- Enterprise office quote requests (the "Request a Quote" form) ----
  app.post('/quote-requests', {
    config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
    schema: {
      ...base,
      summary: 'Request a custom quote (enterprise office)',
      description: 'The app tells the customer "Our team will review your requirements and contact you within 24 hours". Contact details come from the profile.',
      body: QuoteRequestBody,
      response: { 201: QuoteRequestDto, ...errors(400, 401, 403, 429) },
    },
  }, async (req, reply) => {
    const b = req.body;
    const row = await one('fn_quote_request_create', [req.auth!.id, b.approxSquareFootage ?? null, b.floors ?? null, b.restrooms ?? null, b.specialRequirements ?? null, b.contactMethod, b.category]);
    return reply.code(201).send(row);
  });

  app.get('/me/stats', {
    schema: { ...base, summary: 'Profile screen numbers', response: { 200: CustomerStatsDto, ...errors(401, 403) } },
  }, async (req) => one('fn_customer_stats', [req.auth!.id]));

  app.get('/me/favorites/vendors', {
    schema: { ...base, summary: 'My favourite vendors', querystring: PagingQuery, response: { 200: z.array(VendorPublicDto), ...errors(400, 401, 403) } },
  }, async (req) => (await rows<{ isOpen: boolean }>('fn_favorite_vendors', [req.auth!.id, req.query.limit, offsetOf(req.query)])).map((v) => ({ ...v, isStoreOpen: v.isOpen })));

  app.put('/me/favorites/vendors/:id', {
    schema: { ...base, summary: 'Add a vendor to my favourites (safe to repeat)', params: IdParams, response: { 200: MessageBody, ...errors(400, 401, 403, 404) } },
  }, async (req) => {
    await scalar('fn_favorite_add', [req.auth!.id, req.params.id]);
    return { message: 'Added to favourites' };
  });

  app.delete('/me/favorites/vendors/:id', {
    schema: { ...base, summary: 'Remove a vendor from my favourites', params: IdParams, response: { 200: MessageBody, ...errors(400, 401, 403) } },
  }, async (req) => {
    await scalar('fn_favorite_remove', [req.auth!.id, req.params.id]);
    return { message: 'Removed from favourites' };
  });

  app.get('/quote-requests', {
    schema: { ...base, summary: 'My quote requests', response: { 200: z.array(QuoteRequestDto), ...errors(401, 403) } },
  }, async (req) => rows('fn_user_quote_requests', [req.auth!.id]));
};

