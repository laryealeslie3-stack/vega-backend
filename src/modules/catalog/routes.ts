import { z } from 'zod';
import { one, rows, scalar } from '../../db/pg';
import { errors, IdParams, offsetOf, PagingQuery, uuid } from '../../schemas/common';
import { AreaDto, CategoryDto, ServiceDto, VendorDetailPublicDto, VendorPublicDto } from '../../schemas/entities';
import type { AppPlugin } from '../../types/app';
import { notFound } from '../../utils/errors';
import { toArea, toCategory } from '../../utils/http';
import { supportContacts } from '../admin/settings.routes';
import { withBookingInfo, type ServiceRow } from '../bookings/service-pricing';

// The customer's position. With it only what can really be booked there is returned: every vendor area whose radius covers the point.
const near = {
  latitude: z.coerce.number().min(-90).max(90).optional().describe('Send together with longitude: only what is offered at this point'),
  longitude: z.coerce.number().min(-180).max(180).optional(),
};
const bothOrNone = (q: { latitude?: number; longitude?: number }) => (q.latitude === undefined) === (q.longitude === undefined);
const BOTH = 'Send latitude and longitude together';
const ALL = 1000;

const ServicesQuery = PagingQuery.extend({
  ...near,
  categoryId: uuid.optional().describe('Filter by category'),
  areaId: uuid.optional().describe('Only services the vendor offers in this area'),
  q: z.string().trim().min(1).max(100).optional().describe('Search name, description or vendor'),
  sort: z.enum(['price_asc', 'price_desc', 'rating', 'popular']).optional().describe('Default: popular'),
}).refine(bothOrNone, BOTH);
const VendorsQuery = PagingQuery.extend({
  ...near,
  areaId: uuid.optional(),
  categoryId: uuid.optional().describe('Only vendors that offer this category'),
  q: z.string().trim().min(1).max(100).optional().describe('Search business name or description'),
}).refine(bothOrNone, BOTH);
const ServiceQuery = z.object(near).refine(bothOrNone, BOTH);
const AreasQuery = z.object({ q: z.string().trim().min(1).max(100).optional() });

// Public read-only catalog for customers (no login needed to browse). Only approved vendors/services appear.
export const catalogRoutes: AppPlugin = async (app) => {
  const tags = ['Catalog'];

  app.get('/categories', {
    schema: { tags, summary: 'List active categories', response: { 200: z.array(CategoryDto) } },
  }, async () => (await rows('fn_categories', [true])).map(toCategory));

  app.get('/support', {
    schema: {
      tags,
      summary: 'How to reach support',
      description: 'An admin sets the email address and phone number in the platform settings; null when there is none.',
      response: { 200: z.object({ email: z.string().nullable(), phone: z.string().nullable() }) },
    },
  }, supportContacts);

  app.get('/areas', {
    schema: { tags, summary: 'List active service areas', querystring: AreasQuery, response: { 200: z.array(AreaDto), ...errors(400) } },
  }, async (req) => (await rows('fn_areas', [true, req.query.q ?? null])).map(toArea));

  app.get('/services', {
    schema: { tags, summary: 'Search services', querystring: ServicesQuery, response: { 200: z.array(ServiceDto), ...errors(400) } },
  }, async (req) => {
    const q = req.query;
    // The "from" price that customers see depends on the options, so it is only known after loading: sorting by it needs them all
    const byPrice = q.sort === 'price_asc' || q.sort === 'price_desc';
    const page = byPrice ? [ALL, 0] : [q.limit, offsetOf(q)];
    const services = await withBookingInfo(
      q.latitude !== undefined
        ? await rows<ServiceRow>('fn_catalog_services_near', [q.categoryId ?? null, q.q ?? null, q.latitude, q.longitude, q.sort ?? null, ...page])
        : await rows<ServiceRow>('fn_catalog_services', [q.categoryId ?? null, q.q ?? null, q.areaId ?? null, q.sort ?? null, ...page])
    );
    if (!byPrice) return services;
    const sign = q.sort === 'price_asc' ? 1 : -1;
    return services.sort((a, b) => sign * (a.startingPrice - b.startingPrice)).slice(offsetOf(q), offsetOf(q) + q.limit);
  });

  app.get('/services/:id', {
    schema: { tags, summary: 'Service details', params: IdParams, querystring: ServiceQuery, response: { 200: ServiceDto.extend({ isInLocation: z.boolean().optional().describe('With latitude and longitude: can it be booked there?') }), ...errors(400, 404) } },
  }, async (req) => {
    const service = await one<ServiceRow>('fn_catalog_service', [req.params.id]);
    if (!service) throw notFound('Service not found');
    const { latitude, longitude } = req.query;
    const [[info], isInLocation] = await Promise.all([
      withBookingInfo([service]),
      latitude === undefined ? undefined : scalar<boolean>('fn_service_near', [service.id, latitude, longitude]),
    ]);
    return { ...info, ...(isInLocation === undefined ? {} : { isInLocation }) };
  });

  app.get('/vendors/:id', {
    schema: {
      tags,
      summary: 'Vendor details (customer Vendors screen)',
      description: 'Approved vendors only. Adds phone, categories, service areas and the approved services to the list item.',
      params: IdParams,
      response: { 200: VendorDetailPublicDto, ...errors(400, 404) },
    },
  }, async (req) => {
    const v = await one<{ isOpen: boolean }>('fn_catalog_vendor_get', [req.params.id]);
    if (!v) throw notFound('Vendor not found');
    const [extra, own] = await Promise.all([
      one<{ services: { id: string; price: number }[] }>('fn_catalog_vendor_extras', [req.params.id]),
      rows<ServiceRow>('fn_vendor_services', [req.params.id]),
    ]);
    // The same "from" price as on the page of the service
    const from = new Map((await withBookingInfo(own)).map((s) => [s.id, s.startingPrice]));
    const services = (extra?.services ?? []).map((s) => ({ ...s, startingPrice: from.get(s.id) ?? s.price }));
    return { ...v, isStoreOpen: v.isOpen, ...extra, services };
  });

  app.get('/vendors', {
    schema: { tags, summary: 'List approved vendors', querystring: VendorsQuery, response: { 200: z.array(VendorPublicDto), ...errors(400) } },
  }, async (req) => (await (req.query.latitude !== undefined
    ? rows<{ isOpen: boolean }>('fn_catalog_vendors_near', [req.query.latitude, req.query.longitude, req.query.categoryId ?? null, req.query.q ?? null, req.query.limit, offsetOf(req.query)])
    : rows<{ isOpen: boolean }>('fn_catalog_vendors', [req.query.areaId ?? null, req.query.categoryId ?? null, req.query.q ?? null, req.query.limit, offsetOf(req.query)])))
    .map((v) => ({ ...v, isStoreOpen: v.isOpen })));
};
