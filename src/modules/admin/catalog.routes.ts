import { z } from 'zod';
import { one, rows, scalar } from '../../db/pg';
import { bearer, errors, IdParams, MessageBody, offsetOf, PagingQuery } from '../../schemas/common';
import { AreaDto, CategoryDto, ServiceDto } from '../../schemas/entities';
import type { AppPlugin } from '../../types/app';
import { toArea, toCategory } from '../../utils/http';
import { AdminServicesQuery, AreaBody, CategoryBody } from './schemas';

export const adminCatalogRoutes: AppPlugin = async (app) => {
  const base = { tags: ['Admin: Catalog'], security: bearer };

  // ---- Categories ----
  app.get('/admin/categories', {
    schema: { ...base, summary: 'List all categories (including inactive)', response: { 200: z.array(CategoryDto), ...errors(401, 403) } },
  }, async () => (await rows('fn_categories', [false])).map(toCategory));

  app.post('/admin/categories', {
    schema: { ...base, summary: 'Create a category', body: CategoryBody, response: { 201: CategoryDto, ...errors(400, 401, 403, 409) } },
  }, async (req, reply) => {
    const b = req.body;
    return reply.code(201).send(toCategory(await one('fn_category_create', [b.name, b.description ?? null, b.icon ?? null, b.color ?? null, b.sortOrder ?? null])));
  });

  app.put('/admin/categories/:id', {
    schema: { ...base, summary: 'Update a category', params: IdParams, body: CategoryBody.partial(), response: { 200: CategoryDto, ...errors(400, 401, 403, 404, 409) } },
  }, async (req) => {
    const b = req.body;
    return toCategory(await one('fn_category_update', [req.params.id, b.name ?? null, b.description ?? null, b.icon ?? null, b.color ?? null, b.sortOrder ?? null, b.isActive ?? null]));
  });

  app.delete('/admin/categories/:id', {
    schema: { ...base, summary: 'Delete a category (only if it has no services)', params: IdParams, response: { 200: MessageBody, ...errors(400, 401, 403, 404, 409) } },
  }, async (req) => {
    await scalar('fn_category_delete', [req.params.id]);
    return { message: 'Category deleted' };
  });

  // ---- Service areas ----
  app.get('/admin/areas', {
    schema: { ...base, summary: 'List all service areas', response: { 200: z.array(AreaDto), ...errors(401, 403) } },
  }, async () => (await rows('fn_areas', [false, null])).map(toArea));

  app.post('/admin/areas', {
    schema: { ...base, summary: 'Create a service area', body: AreaBody, response: { 201: AreaDto, ...errors(400, 401, 403, 409) } },
  }, async (req, reply) => {
    const b = req.body;
    const area = await one('fn_area_create', [b.name, b.city, b.state, b.pincode ?? null, b.coordinates?.lat ?? null, b.coordinates?.lng ?? null, b.radius ?? null]);
    return reply.code(201).send(toArea(area));
  });

  app.put('/admin/areas/:id', {
    schema: { ...base, summary: 'Update a service area', params: IdParams, body: AreaBody.partial(), response: { 200: AreaDto, ...errors(400, 401, 403, 404, 409) } },
  }, async (req) => {
    const b = req.body;
    return toArea(await one('fn_area_update', [req.params.id, b.name ?? null, b.city ?? null, b.state ?? null, b.pincode ?? null, b.coordinates?.lat ?? null, b.coordinates?.lng ?? null, b.radius ?? null]));
  });

  app.patch('/admin/areas/:id/toggle', {
    schema: { ...base, summary: 'Activate / deactivate a service area', params: IdParams, response: { 200: AreaDto, ...errors(400, 401, 403, 404) } },
  }, async (req) => toArea(await one('fn_area_toggle', [req.params.id])));

  app.delete('/admin/areas/:id', {
    schema: {
      ...base,
      summary: 'Delete a service area',
      description: 'Returns 409 when vendors or services still use the area; deactivate it with `PATCH /admin/areas/{id}/toggle` instead, or send `force=true` to delete it anyway: it is removed from those vendors and services, and the vendors are notified.',
      params: IdParams,
      querystring: z.object({ force: z.enum(['true', 'false']).default('false').describe('Delete it even when it is in use') }),
      response: { 200: MessageBody, ...errors(400, 401, 403, 404, 409) },
    },
  }, async (req) => {
    await scalar('fn_area_delete', [req.params.id, req.auth!.id, req.query.force === 'true']);
    return { message: 'Area deleted' };
  });

  // ---- Live services (read-only; new services come from approved service requests) ----
  app.get('/admin/services', {
    schema: { ...base, summary: 'List live services', querystring: PagingQuery.merge(AdminServicesQuery), response: { 200: z.array(ServiceDto), ...errors(400, 401, 403) } },
  }, async (req) => {
    const q = req.query;
    return rows('fn_admin_services', [q.categoryId ?? null, q.vendorId ?? null, q.status ?? null, q.search ?? null, q.limit, offsetOf(q)]);
  });
};
