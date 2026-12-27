import { z } from 'zod';
import { one, rows, scalar } from '../../db/pg';
import { authenticate, authorize } from '../../plugins/auth';
import { bearer, errors, IdParams, MessageBody, uuid } from '../../schemas/common';
import type { AppPlugin } from '../../types/app';

const CouponDto = z.object({
  id: uuid, code: z.string(), title: z.string(), description: z.string().nullable(),
  discountType: z.enum(['percent', 'fixed']), value: z.number().describe('Percent, or USD'),
  maxDiscount: z.number().nullable(), minOrder: z.number().describe('Lowest service price (before fee and tax); 0 = none'),
  categoryName: z.string().nullable().describe('Only for this category; null = every service'), categoryKey: z.string().nullable(),
  validTo: z.string().describe('ISO 8601 timestamp'),
});

const AdminCouponDto = z.object({
  id: uuid, code: z.string(), title: z.string(), description: z.string().nullable(),
  discountType: z.enum(['percent', 'fixed']), value: z.number(), maxDiscount: z.number().nullable(), minOrder: z.number(),
  categoryId: uuid.nullable(), categoryName: z.string().nullable(),
  startsOn: z.string(), expiresOn: z.string().describe('Last day the coupon works'),
  usageLimit: z.number().nullable(), perUserLimit: z.number(), isActive: z.boolean(), isPublic: z.boolean(),
  used: z.number().describe('Bookings with it that were not cancelled'), discountGiven: z.number().describe('USD, paid by Vega'),
  state: z.enum(['active', 'scheduled', 'expired', 'used_up', 'off']),
});

const usd = z.number().positive().max(100000).multipleOf(0.01);
const CouponBody = z.object({
  code: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{3,20}$/, 'The code needs 3 to 20 letters or numbers, without spaces'),
  title: z.string().trim().min(1, 'Please enter a title').max(80),
  description: z.string().trim().max(300).nullable().default(null),
  discountType: z.enum(['percent', 'fixed']),
  value: usd.describe('Percent (1 to 100), or USD'),
  maxDiscount: usd.nullable().default(null).describe('Highest discount in USD, for a percentage'),
  minOrder: z.number().min(0).max(100000).default(0),
  categoryId: uuid.nullable().default(null),
  startsOn: z.iso.date().optional().describe('First day, in the platform time zone. Default: today'),
  expiresOn: z.iso.date().describe('Last day, included'),
  usageLimit: z.number().int().positive().max(1000000).nullable().default(null).describe('For all customers together; null = no limit'),
  perUserLimit: z.number().int().positive().max(1000).default(1),
  isActive: z.boolean().default(true),
  isPublic: z.boolean().default(true).describe('false = not shown in the app; only customers who know the code can use it'),
}).refine((c) => c.discountType === 'fixed' || c.value <= 100, { path: ['value'], message: 'A percentage can be at most 100' });

/** What customers see. Applying a coupon to a booking: `POST /bookings/coupon`. */
export const couponRoutes: AppPlugin = async (app) => {
  const tags = ['Coupons'];
  app.get('/coupons', {
    schema: { tags, summary: 'Coupons shown to everyone', response: { 200: z.array(CouponDto) } },
  }, async () => rows('fn_coupons_open', [null]));

  app.get('/me/coupons', {
    preValidation: [authenticate, authorize('user')],
    schema: { tags, security: bearer, summary: 'Coupons I can still use', response: { 200: z.array(CouponDto), ...errors(401, 403) } },
  }, async (req) => rows('fn_coupons_open', [req.auth!.id]));
};

/** Registered under the admin module, which checks the role */
export const adminCouponRoutes: AppPlugin = async (app) => {
  const base = { tags: ['Admin: Coupons'], security: bearer };
  const find = async (id: string) => (await rows<{ id: string }>('fn_admin_coupons')).find((c) => c.id === id)!;

  app.get('/admin/coupons', {
    schema: { ...base, summary: 'All coupons and how often they were used', response: { 200: z.array(AdminCouponDto), ...errors(401, 403) } },
  }, async () => rows('fn_admin_coupons'));

  app.post('/admin/coupons', {
    schema: { ...base, summary: 'Add a coupon', body: CouponBody, response: { 201: AdminCouponDto, ...errors(400, 401, 403, 404, 409) } },
  }, async (req, reply) => reply.code(201).send(await find((await scalar<string>('fn_admin_coupon_save', [req.auth!.id, null, JSON.stringify(req.body)]))!)));

  app.put('/admin/coupons/:id', {
    schema: {
      ...base,
      summary: 'Change a coupon',
      description: 'Send all fields. Bookings that already used it keep their discount.',
      params: IdParams, body: CouponBody,
      response: { 200: AdminCouponDto, ...errors(400, 401, 403, 404, 409) },
    },
  }, async (req) => {
    await one('fn_admin_coupon_save', [req.auth!.id, req.params.id, JSON.stringify(req.body)]);
    return find(req.params.id);
  });

  app.delete('/admin/coupons/:id', {
    schema: { ...base, summary: 'Delete a coupon', description: 'Bookings that already used it keep their discount.', params: IdParams, response: { 200: MessageBody, ...errors(400, 401, 403, 404) } },
  }, async (req) => {
    await one('fn_admin_coupon_delete', [req.auth!.id, req.params.id]);
    return { message: 'Coupon deleted' };
  });
};
