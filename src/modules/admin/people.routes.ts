import { z } from 'zod';
import { one, rows } from '../../db/pg';
import { bearer, errors, IdParams, offsetOf, PagingQuery } from '../../schemas/common';
import { AdminUserDto, ServiceBoyDto } from '../../schemas/entities';
import type { AppPlugin } from '../../types/app';
import { notFound } from '../../utils/errors';
import { toServiceBoy } from '../../utils/http';
import { BoysQuery, StatusBody, UsersQuery } from './schemas';

export const adminPeopleRoutes: AppPlugin = async (app) => {
  const base = { tags: ['Admin: People'], security: bearer };

  // ---- Service boys ----
  app.get('/admin/service-boys', {
    schema: { ...base, summary: 'List service boys (all vendors)', querystring: PagingQuery.merge(BoysQuery), response: { 200: z.array(ServiceBoyDto), ...errors(400, 401, 403) } },
  }, async (req) => {
    const q = req.query;
    return (await rows('fn_service_boys', [q.vendorId ?? null, q.status ?? null, q.search ?? null, q.limit, offsetOf(q)])).map(toServiceBoy);
  });

  app.get('/admin/service-boys/:id', {
    schema: { ...base, summary: 'Service boy details', params: IdParams, response: { 200: ServiceBoyDto, ...errors(400, 401, 403, 404) } },
  }, async (req) => {
    const boy = await one('fn_service_boy_get', [req.params.id, null]);
    if (!boy) throw notFound('Service boy not found');
    return toServiceBoy(boy);
  });

  app.patch('/admin/service-boys/:id/status', {
    schema: { ...base, summary: 'Set a service boy status (active / inactive / suspended)', params: IdParams, body: StatusBody, response: { 200: ServiceBoyDto, ...errors(400, 401, 403, 404) } },
  }, async (req) => toServiceBoy(await one('fn_admin_service_boy_set_status', [req.params.id, req.auth!.id, req.body.status])));

  // ---- Customers ----
  app.get('/admin/users', {
    schema: { ...base, summary: 'List customers', querystring: PagingQuery.merge(UsersQuery), response: { 200: z.array(AdminUserDto), ...errors(400, 401, 403) } },
  }, async (req) => {
    const q = req.query;
    return rows('fn_admin_users', [q.search ?? null, q.status ?? null, q.limit, offsetOf(q)]);
  });

  app.get('/admin/users/:id', {
    schema: { ...base, summary: 'Customer details', params: IdParams, response: { 200: AdminUserDto, ...errors(400, 401, 403, 404) } },
  }, async (req) => {
    const user = await one('fn_admin_user_get', [req.params.id]);
    if (!user) throw notFound('User not found');
    return user;
  });

  app.patch('/admin/users/:id/status', {
    schema: { ...base, summary: 'Suspend / reactivate a customer', params: IdParams, body: StatusBody, response: { 200: AdminUserDto, ...errors(400, 401, 403, 404) } },
  }, async (req) => one('fn_admin_user_set_status', [req.params.id, req.auth!.id, req.body.status]));
};
