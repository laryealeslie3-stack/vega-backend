import { z } from 'zod';
import { one, rows } from '../../db/pg';
import { errors, IdParams, offsetOf, PagingQuery, uuid } from '../../schemas/common';
import { AreaDto, CategoryDto, ServiceDto, VendorDetailPublicDto, VendorPublicDto } from '../../schemas/entities';
import type { AppPlugin } from '../../types/app';
import { notFound } from '../../utils/errors';
import { toArea, toCategory } from '../../utils/http';

const ServicesQuery = PagingQuery.extend({
  categoryId: uuid.optional().describe('Filter by category'),
  areaId: uuid.optional().describe('Only services the vendor offers in this area'),
  q: z.string().trim().min(1).max(100).optional().describe('Search name, description or vendor'),
  sort: z.enum(['price_asc', 'price_desc', 'rating', 'popular']).optional().describe('Default: popular'),
});
const VendorsQuery = PagingQuery.extend({
  areaId: uuid.optional(),
  categoryId: uuid.optional().describe('Only vendors that offer this category'),
  q: z.string().trim().min(1).max(100).optional().describe('Search business name or description'),
});
const AreasQuery = z.object({ q: z.string().trim().min(1).max(100).optional() });

// Public read-only catalog for customers (no login needed to browse). Only approved vendors/services appear.
export const catalogRoutes: AppPlugin = async (app) => {
  const tags = ['Catalog'];

  app.get('/categories', {
    schema: { tags, summary: 'List active categories', response: { 200: z.array(CategoryDto) } },
  }, async () => (await rows('fn_categories', [true])).map(toCategory));

  app.get('/areas', {
    schema: { tags, summary: 'List active service areas', querystring: AreasQuery, response: { 200: z.array(AreaDto), ...errors(400) } },
  }, async (req) => (await rows('fn_areas', [true, req.query.q ?? null])).map(toArea));

  app.get('/services', {
    schema: { tags, summary: 'Search services', querystring: ServicesQuery, response: { 200: z.array(ServiceDto), ...errors(400) } },
  }, async (req) => {
    const q = req.query;
    return rows('fn_catalog_services', [q.categoryId ?? null, q.q ?? null, q.areaId ?? null, q.sort ?? null, q.limit, offsetOf(q)]);
  });

  app.get('/services/:id', {
    schema: { tags, summary: 'Service details', params: IdParams, response: { 200: ServiceDto, ...errors(400, 404) } },
  }, async (req) => {
    const service = await one('fn_catalog_service', [req.params.id]);
    if (!service) throw notFound('Service not found');
    return service;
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
    const extra = await one('fn_catalog_vendor_extras', [req.params.id]);
    return { ...v, isStoreOpen: v.isOpen, ...extra };
  });

  app.get('/vendors', {
    schema: { tags, summary: 'List approved vendors', querystring: VendorsQuery, response: { 200: z.array(VendorPublicDto), ...errors(400) } },
  }, async (req) => (await rows<{ isOpen: boolean }>('fn_catalog_vendors', [req.query.areaId ?? null, req.query.categoryId ?? null, req.query.q ?? null, req.query.limit, offsetOf(req.query)]))
    .map((v) => ({ ...v, isStoreOpen: v.isOpen })));
};
