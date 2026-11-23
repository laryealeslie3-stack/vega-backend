import { z } from 'zod';
import { one, rows } from '../../db/pg';
import { toServiceRequest } from '../../utils/http';
import { bearer, errors, IdParams, offsetOf, PagingQuery } from '../../schemas/common';
import { ServiceRequestDto } from '../../schemas/entities';
import type { AppPlugin } from '../../types/app';
import { notFound } from '../../utils/errors';
import { ReasonBody, ServiceRequestsAdminQuery } from './schemas';

/** Admin "Service Requests" screen: vendors' Add New Service requests */
export const adminServiceRequestRoutes: AppPlugin = async (app) => {
  const base = { tags: ['Admin: Catalog'], security: bearer };

  app.get('/admin/service-requests', {
    schema: { ...base, summary: 'List service requests', querystring: PagingQuery.merge(ServiceRequestsAdminQuery), response: { 200: z.array(ServiceRequestDto), ...errors(400, 401, 403) } },
  }, async (req) => {
    const q = req.query;
    return (await rows('fn_admin_service_requests', [q.status ?? null, q.search ?? null, q.limit, offsetOf(q)])).map(toServiceRequest);
  });

  app.get('/admin/service-requests/:id', {
    schema: { ...base, summary: 'Service request details', params: IdParams, response: { 200: ServiceRequestDto, ...errors(400, 401, 403, 404) } },
  }, async (req) => {
    const r = await one('fn_service_request_get', [req.params.id, null]);
    if (!r) throw notFound('Service request not found');
    return toServiceRequest(r);
  });

  app.patch('/admin/service-requests/:id/approve', {
    schema: {
      ...base,
      summary: 'Approve a service request',
      description: 'Creates the live service for the requested areas ("Service has been approved and is now visible on the platform").',
      params: IdParams,
      response: { 200: ServiceRequestDto, ...errors(400, 401, 403, 404, 409) },
    },
  }, async (req) => toServiceRequest(await one('fn_admin_service_request_review', [req.params.id, req.auth!.id, true, null])));

  app.patch('/admin/service-requests/:id/reject', {
    schema: { ...base, summary: 'Reject a service request (reason required)', params: IdParams, body: ReasonBody, response: { 200: ServiceRequestDto, ...errors(400, 401, 403, 404, 409) } },
  }, async (req) => toServiceRequest(await one('fn_admin_service_request_review', [req.params.id, req.auth!.id, false, req.body.reason])));
};
