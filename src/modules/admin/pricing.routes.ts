import { z } from 'zod';
import { one, rows } from '../../db/pg';
import { bearer, errors } from '../../schemas/common';
import { PricingDto } from '../../schemas/booking';
import type { AppPlugin } from '../../types/app';
import { getSettings } from '../bookings/mapper';
import { describePricing, type RuleRow, type Slug } from '../bookings/pricing';
import { CategoryParams } from '../bookings/schemas';

const KeyParams = CategoryParams.extend({
  key: z.string().trim().min(1).max(60).describe('Option key: base, or group.name such as extra.balcony, cleaning_type.deep, car_type.suv'),
});
const OptionBody = z.object({
  label: z.string().trim().min(1).max(120).optional(),
  type: z.enum(['fixed', 'multiplier', 'surcharge']).optional(),
  value: z.number().min(0).max(100000).optional().describe('USD (base / surcharge) or the multiplier'),
  requiresQuote: z.boolean().optional().describe('true = the customer must request a custom quote (e.g. enterprise office)'),
  description: z.string().trim().max(500).optional(),
  included: z.array(z.string().trim().min(1).max(120)).max(20).optional(),
  durationLabel: z.string().trim().max(40).optional(),
  examples: z.string().trim().max(300).optional().describe('e.g. example car models'),
  active: z.boolean().optional().describe('false = hide the option from everyone'),
  sortOrder: z.number().int().min(0).max(1000).optional(),
});

/** Platform (admin) defaults: prices and the text the booking screens show */
export const adminPricingRoutes: AppPlugin = async (app) => {
  const base = { tags: ['Admin: Pricing'], security: bearer };
  const load = async (slug: Slug) => {
    const [list, s] = await Promise.all([rows<RuleRow>('fn_admin_pricing_for_slug', [slug]), getSettings()]);
    return describePricing(slug, list, s.platformFee, s.taxRate);
  };

  app.get('/admin/pricing/:category', {
    schema: {
      ...base,
      summary: 'Platform options of a category, including switched-off ones',
      params: CategoryParams,
      response: { 200: PricingDto, ...errors(400, 401, 403, 404) },
    },
  }, async (req) => load(req.params.category as Slug));

  app.put('/admin/pricing/:category/:key', {
    schema: {
      ...base,
      summary: 'Create or edit a platform option (price, label, description, included list, duration, example models)',
      description:
        'Fields you leave out keep their current value; a new option needs label, type and value. Existing bookings keep their price breakdown. ' +
        'Vendors can still override the price and text for their own store.',
      params: KeyParams,
      body: OptionBody,
      response: { 200: PricingDto, ...errors(400, 401, 403, 404) },
    },
  }, async (req) => {
    const b = req.body;
    await one('fn_admin_pricing_upsert', [
      req.auth!.id, req.params.category, req.params.key, b.label ?? null, b.type ?? null, b.value ?? null, b.requiresQuote ?? null,
      b.description ?? null, b.included ?? null, b.durationLabel ?? null, b.examples ?? null, b.active ?? null, b.sortOrder ?? null,
    ]);
    return load(req.params.category as Slug);
  });
};
