import { z } from 'zod';
import { env } from '../../config/env';
import { one, rows, scalar } from '../../db/pg';
import { bearer, errors, IdParams, MessageBody, offsetOf, PagingQuery } from '../../schemas/common';
import { PricingDto, ReviewDto } from '../../schemas/booking';
import { getSettings } from '../bookings/mapper';
import { describePricing, loadVendorRules, type Slug } from '../bookings/pricing';
import { flowOf, loadServiceRules, mergeOverrides, type OverrideInput, type ServiceRow } from '../bookings/service-pricing';
import { ReviewsQuery } from '../bookings/schemas';
import { LocationDto, ServiceBoyCreatedDto, ServiceBoyDto, ServiceDto, ServiceRequestDto, VendorDto } from '../../schemas/entities';
import type { AppPlugin } from '../../types/app';
import { hashPassword, randomToken } from '../../utils/crypto';
import { AppError, notFound } from '../../utils/errors';
import { toAdminVendor, toLocation, toService, toServiceBoy, toServiceRequest } from '../../utils/http';
import { sendEmail } from '../../utils/mailer';
import { changePassword } from '../auth/service';
import { vendorGuard } from './guard';
import {
  BoyCreateBody, BoysQuery, BoyUpdateBody, LocationAddBody, LocationUpdateBody, ProfileBody, ServiceRequestBody,
  ServicePricingBody, ServiceRequestsQuery, ServiceUpdateBody, VendorChangePasswordBody,
} from './schemas';
import { DocumentBody, DocumentDto, EarningsQuery, VendorEarningsDto } from './schemas';

/** The option prices of the "Add New Service" screen, checked against the category's options */
async function requestOverrides(vendorId: string, categoryId: string, input: OverrideInput[]) {
  const category = (await rows<{ id: string; bookingKey: string | null }>('fn_categories', [true])).find((c) => c.id === categoryId);
  const slug = flowOf(category?.bookingKey);
  const vendorRules = slug ? (await loadVendorRules(slug, [vendorId])).get(vendorId) ?? [] : [];
  return mergeOverrides(slug, vendorRules, {}, input);
}

/** Vendor portal (role = vendor). Only approved vendors can log in. */
export const vendorPortalRoutes: AppPlugin = async (app) => {
  for (const hook of vendorGuard) app.addHook('preValidation', hook);
  const base = { tags: ['Vendor'], security: bearer };

  // ---- Profile ----
  /** With the commission that counts for this vendor: its own, else the platform's */
  const profile = async (row: Parameters<typeof toAdminVendor>[0]) => {
    const vendor = toAdminVendor(row);
    return { ...vendor, commissionRate: vendor.commissionRate ?? (await getSettings()).commissionPct };
  };

  app.get('/vendor/profile', {
    schema: { ...base, summary: 'My vendor profile', response: { 200: VendorDto, ...errors(401, 403) } },
  }, async (req) => profile(await one('fn_vendor_get_by_id', [req.vendorId])));

  app.put('/vendor/profile', {
    schema: { ...base, summary: 'Update my vendor profile', body: ProfileBody, response: { 200: VendorDto, ...errors(400, 401, 403) } },
  }, async (req) => {
    const b = req.body;
    if (b.operatingHours !== undefined) await scalar('fn_vendor_set_operating_hours', [req.vendorId, b.operatingHours]);
    return profile(await one('fn_vendor_update_profile', [
      req.vendorId, b.businessName ?? null, b.ownerName ?? null, b.phone ?? null, b.description ?? null,
      b.yearsInBusiness == null ? null : Number(b.yearsInBusiness),
    ]));
  });

  app.post('/vendor/change-password', {
    schema: { ...base, summary: 'Change password (signs out all sessions)', body: VendorChangePasswordBody, response: { 200: MessageBody, ...errors(400, 401) } },
  }, async (req) => {
    await changePassword(req.auth!.id, req.body.currentPassword, req.body.newPassword);
    return { message: 'Password updated. Please log in again.' };
  });

  // ---- Locations (areas the vendor serves) ----
  app.get('/vendor/locations', {
    schema: { ...base, summary: 'List my service locations', response: { 200: z.array(LocationDto), ...errors(401, 403) } },
  }, async (req) => (await rows('fn_vendor_locations', [req.vendorId])).map(toLocation));

  app.post('/vendor/locations', {
    schema: { ...base, summary: 'Add a service location', body: LocationAddBody, response: { 201: LocationDto, ...errors(400, 401, 403) } },
  }, async (req, reply) => {
    const b = req.body;
    const loc = await one('fn_vendor_location_add', [
      req.vendorId, b.name, b.city, b.state, b.pincode ?? null, b.coordinates?.lat ?? null, b.coordinates?.lng ?? null, b.radius ?? null,
    ]);
    return reply.code(201).send(toLocation(loc));
  });

  app.put('/vendor/locations/:id', {
    schema: { ...base, summary: 'Update a location radius', params: IdParams, body: LocationUpdateBody, response: { 200: LocationDto, ...errors(400, 401, 404) } },
  }, async (req) => toLocation(await one('fn_vendor_location_update', [req.vendorId, req.params.id, req.body.serviceRadius ?? null])));

  app.patch('/vendor/locations/:id/toggle', {
    schema: { ...base, summary: 'Activate / deactivate a location', params: IdParams, response: { 200: LocationDto, ...errors(400, 401, 404) } },
  }, async (req) => toLocation(await one('fn_vendor_location_toggle', [req.vendorId, req.params.id])));

  app.delete('/vendor/locations/:id', {
    schema: { ...base, summary: 'Remove a location', params: IdParams, response: { 200: MessageBody, ...errors(400, 401, 404) } },
  }, async (req) => {
    await scalar('fn_vendor_location_delete', [req.vendorId, req.params.id]);
    return { message: 'Location removed' };
  });

  // ---- Services (the vendor "Services" screen: list + on/off switch) ----
  app.get('/vendor/services', {
    schema: { ...base, summary: 'List my live services', response: { 200: z.array(ServiceDto), ...errors(401, 403) } },
  }, async (req) => (await rows('fn_vendor_services', [req.vendorId])).map(toService));

  app.patch('/vendor/services/:id/toggle', {
    schema: { ...base, summary: 'Switch a service on / off', params: IdParams, response: { 200: ServiceDto, ...errors(400, 401, 404, 409) } },
  }, async (req) => toService(await one('fn_vendor_service_toggle', [req.vendorId, req.params.id])));

  app.put('/vendor/services/:id', {
    schema: {
      ...base,
      summary: 'Edit a live service (name, description, price, duration, areas)',
      description: 'Changes apply immediately (no new admin approval). Only approved or switched-off services can be edited.',
      params: IdParams,
      body: ServiceUpdateBody,
      response: { 200: ServiceDto, ...errors(400, 401, 404, 409) },
    },
  }, async (req) => {
    const b = req.body;
    return toService(await one('fn_vendor_service_update', [req.vendorId, req.params.id, b.name ?? null, b.description ?? null, b.price ?? null, b.duration ?? null, b.areaIds ?? null]));
  });

  // Price editor of one service (tap a service on the Services screen)
  const ownService = async (vendorId: string, id: string) => {
    const service = (await rows<ServiceRow>('fn_vendor_services', [vendorId])).find((s) => s.id === id);
    if (!service) throw notFound('Service not found');
    const slug = flowOf(service.categoryKey);
    if (!slug) throw new AppError(409, 'NO_OPTIONS', 'Services in this category have one fixed price and no options');
    return { service, slug };
  };
  const servicePricing = async (service: ServiceRow, slug: Slug) => {
    return describePricing(slug, await loadServiceRules(slug, service));
  };

  app.get('/vendor/services/:id/pricing', {
    schema: {
      ...base,
      summary: 'Option prices of one of my services',
      description: '`serviceBase` is the price of the service. Each option shows `value` (what this service charges), `platformValue` (the standard price), `customized` and `enabled`. 409 for a service without options.',
      params: IdParams,
      response: { 200: PricingDto, ...errors(400, 401, 404, 409) },
    },
  }, async (req) => {
    const { service, slug } = await ownService(req.vendorId!, req.params.id);
    return servicePricing(service, slug);
  });

  app.put('/vendor/services/:id/pricing', {
    schema: {
      ...base,
      summary: 'Change the price and the option prices of one of my services',
      description: 'Applies immediately to new bookings of this service only. Send only what changes.',
      params: IdParams,
      body: ServicePricingBody,
      response: { 200: PricingDto, ...errors(400, 401, 404, 409) },
    },
  }, async (req) => {
    const { service, slug } = await ownService(req.vendorId!, req.params.id);
    const vendorRules = (await loadVendorRules(slug, [service.vendorId])).get(service.vendorId) ?? [];
    const merged = mergeOverrides(slug, vendorRules, service.pricingOverrides, req.body.overrides);
    const updated = await one<ServiceRow>('fn_vendor_service_pricing_set', [req.vendorId, service.id, req.body.price ?? null, JSON.stringify(merged)]);
    return servicePricing(updated!, slug);
  });

  app.delete('/vendor/services/:id', {
    schema: { ...base, summary: 'Delete a service (only when it has no bookings)', params: IdParams, response: { 200: MessageBody, ...errors(400, 401, 404, 409) } },
  }, async (req) => {
    await scalar('fn_vendor_service_delete', [req.vendorId, req.params.id]);
    return { message: 'Service deleted' };
  });

  // ---- Service requests ("Add New Service" -> admin approval) ----
  app.get('/vendor/service-requests', {
    schema: { ...base, summary: 'My service requests (My Service Requests screen)', querystring: ServiceRequestsQuery, response: { 200: z.array(ServiceRequestDto), ...errors(400, 401, 403) } },
  }, async (req) => (await rows('fn_vendor_service_requests', [req.vendorId, req.query.status ?? null])).map(toServiceRequest));

  app.post('/vendor/service-requests', {
    schema: {
      ...base,
      summary: 'Submit a new service for admin approval (Add New Service screen)',
      description: 'Once an admin approves it, the service goes live in the selected areas.',
      body: ServiceRequestBody,
      response: { 201: ServiceRequestDto, ...errors(400, 401, 403) },
    },
  }, async (req, reply) => {
    const b = req.body;
    const created = await one('fn_service_request_create', [
      req.vendorId, b.categoryId, b.serviceName, b.description, b.price, b.duration, b.areaIds ?? b.locationIds,
      JSON.stringify(b.pricingOverrides?.length ? await requestOverrides(req.vendorId!, b.categoryId, b.pricingOverrides) : {}),
    ]);
    return reply.code(201).send(toServiceRequest(created));
  });

  app.get('/vendor/service-requests/:id', {
    schema: { ...base, summary: 'Service request details', params: IdParams, response: { 200: ServiceRequestDto, ...errors(400, 401, 404) } },
  }, async (req) => {
    const r = await one('fn_service_request_get', [req.params.id, req.vendorId]);
    if (!r) throw notFound('Service request not found');
    return toServiceRequest(r);
  });

  app.post('/vendor/service-requests/:id/resubmit', {
    schema: { ...base, summary: 'Resubmit a rejected request', params: IdParams, response: { 200: ServiceRequestDto, ...errors(400, 401, 404, 409) } },
  }, async (req) => toServiceRequest(await one('fn_service_request_resubmit', [req.vendorId, req.params.id])));

  // ---- Service boys (team) ----
  app.get('/vendor/service-boys', {
    schema: { ...base, summary: 'List my service boys', querystring: PagingQuery.merge(BoysQuery), response: { 200: z.array(ServiceBoyDto), ...errors(400, 401) } },
  }, async (req) => {
    const q = req.query;
    return (await rows('fn_service_boys', [req.vendorId, q.status ?? null, q.q ?? null, q.limit, offsetOf(q)])).map(toServiceBoy);
  });

  app.post('/vendor/service-boys', {
    schema: {
      ...base,
      summary: 'Create a service boy',
      description: 'Creates a `serviceBoy` login with a temporary password (emailed; they must change it on first login).',
      body: BoyCreateBody,
      response: { 201: ServiceBoyCreatedDto, ...errors(400, 401, 403, 409) },
    },
  }, async (req, reply) => {
    const b = req.body;
    const temporaryPassword = randomToken(9);
    const boy = toServiceBoy(await one('fn_service_boy_create', [req.vendorId, b.email, await hashPassword(temporaryPassword), b.name, b.phone]));
    const mailed = await sendEmail(
      b.email,
      'Your Vega service-boy account',
      `Hi ${b.name},\n\nYour account was created.\nEmail: ${b.email}\nTemporary password: ${temporaryPassword}\n\nYou will be asked to change it on first login.\nApp: ${env.APP_URL}`,
    );
    // In production the vendor only sees the password when the email could not be sent; otherwise nobody would know it
    return reply.code(201).send(env.NODE_ENV === 'production' && mailed ? boy : { ...boy, temporaryPassword });
  });

  app.get('/vendor/service-boys/:id', {
    schema: { ...base, summary: 'Service boy details', params: IdParams, response: { 200: ServiceBoyDto, ...errors(400, 401, 404) } },
  }, async (req) => {
    const boy = await one('fn_service_boy_get', [req.params.id, req.vendorId]);
    if (!boy) throw notFound('Service boy not found');
    return toServiceBoy(boy);
  });

  app.put('/vendor/service-boys/:id', {
    schema: { ...base, summary: 'Update a service boy (or deactivate)', params: IdParams, body: BoyUpdateBody, response: { 200: ServiceBoyDto, ...errors(400, 401, 404) } },
  }, async (req) => {
    const b = req.body;
    return toServiceBoy(await one('fn_service_boy_update', [req.vendorId, req.params.id, b.name ?? null, b.phone ?? null, b.status ?? null]));
  });

  app.get('/vendor/service-boys/:id/location', {
    schema: {
      ...base,
      summary: "A service boy's last known location (the Track button)",
      description: 'Updated whenever the service boy app sends its location. `updatedAt` tells how fresh it is; coordinates are null until the first update.',
      params: IdParams,
      response: { 200: z.object({ latitude: z.number().nullable(), longitude: z.number().nullable(), updatedAt: z.string().nullable(), isOnline: z.boolean() }), ...errors(400, 401, 404) },
    },
  }, async (req) => one('fn_vendor_service_boy_location', [req.vendorId, req.params.id]));

  app.get('/vendor/earnings', {
    schema: {
      ...base,
      summary: 'My earnings (completed bookings)',
      description:
        'Per job: gross = service price, platform commission (my commission rate, else the platform default), the service-boy share (platform setting, 0 by default) and my net. ' +
        '`pending` = net not settled yet. `balance` = what is open between Vega and me now, for all periods: see `GET /admin/vendor-balances`.',
      querystring: EarningsQuery,
      response: { 200: VendorEarningsDto, ...errors(400, 401, 403) },
    },
  }, async (req) => {
    const tz = (await getSettings()).timezone;
    const period = req.query.period;
    const [sum, days, balance] = await Promise.all([one('fn_vendor_earnings', [req.vendorId, period, tz]), rows('fn_vendor_earnings_days', [req.vendorId, period, tz]), one('fn_vendor_balances', [req.vendorId])]);
    return { period, ...sum, days, balance };
  });

  app.get('/vendor/documents', {
    schema: { ...base, summary: 'My documents (licence, insurance ...)', response: { 200: z.array(DocumentDto), ...errors(401, 403) } },
  }, async (req) => rows('fn_vendor_documents', [req.vendorId]));

  app.post('/vendor/documents', {
    schema: {
      ...base,
      summary: 'Attach a document',
      description: 'Upload the file with `POST /uploads` first and send the returned `url` here. Admins see the documents on the application.',
      body: DocumentBody,
      response: { 201: DocumentDto, ...errors(400, 401, 403) },
    },
  }, async (req, reply) => reply.code(201).send(await one('fn_vendor_document_add', [req.vendorId, req.body.url, req.body.docType ?? null])));

  app.delete('/vendor/documents/:id', {
    schema: { ...base, summary: 'Remove a document', params: IdParams, response: { 200: MessageBody, ...errors(400, 401, 403, 404) } },
  }, async (req) => {
    await scalar('fn_vendor_document_delete', [req.vendorId, req.params.id]);
    return { message: 'Document removed' };
  });

  app.get('/vendor/reviews', {
    schema: { ...base, summary: 'Reviews of my store', querystring: ReviewsQuery, response: { 200: z.array(ReviewDto), ...errors(400, 401, 403) } },
  }, async (req) => rows('fn_vendor_reviews', [req.vendorId, req.query.sort ?? null, req.query.limit, offsetOf(req.query)]));

  app.delete('/vendor/service-boys/:id', {
    schema: { ...base, summary: 'Delete a service boy (only if no job history)', params: IdParams, response: { 200: MessageBody, ...errors(400, 401, 404, 409) } },
  }, async (req) => {
    await scalar('fn_service_boy_delete', [req.vendorId, req.params.id]);
    return { message: 'Service boy deleted' };
  });
};
