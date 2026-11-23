import { z } from 'zod';
import { one, rows } from '../../db/pg';
import { bearer, errors, IdParams, offsetOf, PagingQuery } from '../../schemas/common';
import { AdminVendorCreatedDto, VendorDetailDto, VendorDto, VendorRequestDto } from '../../schemas/entities';
import type { AppPlugin } from '../../types/app';
import { hashPassword, randomToken } from '../../utils/crypto';
import { notFound } from '../../utils/errors';
import { toAdminVendor, toVendorRequest } from '../../utils/http';
import { AdminVendorCreateBody, ApproveVendorBody, OptionalReasonBody, ReasonBody, RequestsQuery, VendorsQuery } from './schemas';

export const adminVendorRoutes: AppPlugin = async (app) => {
  const base = { tags: ['Admin: Vendors'], security: bearer };
  const review = (id: string, adminId: string, action: string, reason: string | null, commissionRate: number | null = null, notes: string | null = null) =>
    one('fn_vendor_review', [id, adminId, action, reason, commissionRate, notes]);

  // ---------------- Vendors list / detail (admin "Vendors" screen) ----------------
  app.get('/admin/vendors', {
    schema: {
      ...base,
      summary: 'List vendors',
      description: 'Each item matches the Vendors screen: `name`, `businessName`, `email`, `status` (approved shows as `active`), `totalBookings`, `rating`, `services`.',
      querystring: PagingQuery.merge(VendorsQuery),
      response: { 200: z.array(VendorDto), ...errors(400, 401, 403) },
    },
  }, async (req) => {
    const q = req.query;
    return (await rows('fn_vendors_admin', [q.status ?? null, q.search ?? null, q.limit, offsetOf(q)])).map(toAdminVendor);
  });

  app.get('/admin/vendors/pending', {
    schema: { ...base, summary: 'Vendors awaiting review', response: { 200: z.array(VendorDto), ...errors(401, 403) } },
  }, async () => (await rows('fn_vendors_admin', ['pending', null, 100, 0])).map(toAdminVendor));

  app.get('/admin/vendors/:id', {
    schema: { ...base, summary: 'Vendor details', params: IdParams, response: { 200: VendorDetailDto, ...errors(400, 401, 403, 404) } },
  }, async (req) => {
    const vendor = await one('fn_vendor_get_by_id', [req.params.id]);
    if (!vendor) throw notFound('Vendor not found');
    return toAdminVendor(vendor);
  });

  // ---------------- Add New Vendor (admin/add-vendor.tsx) ----------------
  app.post('/admin/vendors', {
    schema: {
      ...base,
      summary: 'Create a vendor account with a temporary password',
      description:
        'The "Add New Vendor" screen. The vendor is created already approved and must change the password on first login. ' +
        'Use `GET /categories` and `GET /areas` for the IDs. The response carries the credentials the screen shows in its success dialog.',
      body: AdminVendorCreateBody,
      response: { 201: AdminVendorCreatedDto, ...errors(400, 401, 403, 409) },
    },
  }, async (req, reply) => {
    const b = req.body;
    const temporaryPassword = b.temporaryPassword ?? randomToken(9);
    const created = await one<{ vendorId: string }>('fn_admin_vendor_create', [
      req.auth!.id, b.email, await hashPassword(temporaryPassword), b.ownerName, b.phone,
      b.businessName, b.businessDescription ?? null, b.categoryIds, b.areaIds,
    ]);
    const vendor = toAdminVendor(await one('fn_vendor_get_by_id', [created!.vendorId]));
    return reply.code(201).send({ vendor, credentials: { email: vendor.email, temporaryPassword } });
  });

  // ---------------- Approve / reject / suspend / reactivate ----------------
  app.patch('/admin/vendors/:id/approve', {
    schema: {
      ...base,
      summary: 'Approve a vendor',
      description: "Enables the vendor's login and activates their areas. Optional body: `commissionRate` (percent) and `notes`.",
      params: IdParams,
      body: ApproveVendorBody,
      response: { 200: VendorDto, ...errors(400, 401, 403, 404, 409) },
    },
  }, async (req) => toAdminVendor(await review(req.params.id, req.auth!.id, 'approve', null, req.body?.commissionRate ?? null, req.body?.notes ?? null)));

  app.patch('/admin/vendors/:id/reject', {
    schema: { ...base, summary: 'Reject a vendor (reason required)', params: IdParams, body: ReasonBody, response: { 200: VendorDto, ...errors(400, 401, 403, 404, 409) } },
  }, async (req) => toAdminVendor(await review(req.params.id, req.auth!.id, 'reject', req.body.reason)));

  app.patch('/admin/vendors/:id/suspend', {
    schema: {
      ...base,
      summary: 'Suspend an approved vendor',
      description: "Blocks login and hides all of the vendor's services.",
      params: IdParams,
      body: OptionalReasonBody,
      response: { 200: VendorDto, ...errors(400, 401, 403, 404, 409) },
    },
  }, async (req) => toAdminVendor(await review(req.params.id, req.auth!.id, 'suspend', req.body?.reason ?? null)));

  app.patch('/admin/vendors/:id/reactivate', {
    schema: { ...base, summary: 'Reactivate a suspended vendor', params: IdParams, response: { 200: VendorDto, ...errors(400, 401, 403, 404, 409) } },
  }, async (req) => toAdminVendor(await review(req.params.id, req.auth!.id, 'reactivate', null)));

  // ---------------- Vendor applications (vendor-requests / vendor-request-detail screens) ----------------
  const reqBase = { tags: ['Admin: Vendors'], security: bearer };

  app.get('/admin/vendor-requests', {
    schema: {
      ...reqBase,
      summary: 'Vendor applications (VendorListingRequest shape)',
      description: 'Statuses: pending, under_review, approved, rejected. Contains only what the sign-up form collects.',
      querystring: PagingQuery.merge(RequestsQuery),
      response: { 200: z.array(VendorRequestDto), ...errors(400, 401, 403) },
    },
  }, async (req) => {
    const q = req.query;
    return (await rows('fn_vendors_admin', [q.status ?? null, q.search ?? null, q.limit, offsetOf(q)])).map(toVendorRequest);
  });

  app.get('/admin/vendor-requests/:id', {
    schema: { ...reqBase, summary: 'Vendor application details', params: IdParams, response: { 200: VendorRequestDto, ...errors(400, 401, 403, 404) } },
  }, async (req) => {
    const v = await one('fn_vendor_get_by_id', [req.params.id]);
    if (!v) throw notFound('Vendor application not found');
    return toVendorRequest(v);
  });

  app.patch('/admin/vendor-requests/:id/approve', {
    schema: { ...reqBase, summary: 'Approve an application (same as approving the vendor)', params: IdParams, body: ApproveVendorBody, response: { 200: VendorRequestDto, ...errors(400, 401, 403, 404, 409) } },
  }, async (req) => toVendorRequest(await review(req.params.id, req.auth!.id, 'approve', null, req.body?.commissionRate ?? null, req.body?.notes ?? null)));

  app.patch('/admin/vendor-requests/:id/reject', {
    schema: { ...reqBase, summary: 'Reject an application (reason required)', params: IdParams, body: ReasonBody, response: { 200: VendorRequestDto, ...errors(400, 401, 403, 404, 409) } },
  }, async (req) => toVendorRequest(await review(req.params.id, req.auth!.id, 'reject', req.body.reason)));
};
