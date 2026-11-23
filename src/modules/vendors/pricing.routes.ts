import { z } from 'zod';
import { scalar } from '../../db/pg';
import { bearer, errors, MessageBody } from '../../schemas/common';
import { PricingDto } from '../../schemas/booking';
import type { AppPlugin } from '../../types/app';
import { getSettings } from '../bookings/mapper';
import { describePricing, loadVendorRules, ruleKeyOf, type Slug } from '../bookings/pricing';
import { CategoryParams } from '../bookings/schemas';
import { vendorGuard } from './guard';

const KeyParams = CategoryParams.extend({ key: z.string().trim().min(1).max(60).describe('Option key, e.g. extra.oven, cleaning_type.deep, base') });
const BulkBody = z.object({
  overrides: z.array(z.object({
    field: z.string().trim().min(1).max(40).describe('Screen field, e.g. cleaningType, carType, extras; or `base`'),
    key: z.string().trim().max(40).default('').describe('Option key within the field (ignored for `base`)'),
    value: z.number().min(0).max(100000).optional().describe('Your price (USD), or the multiplier'),
    enabled: z.boolean().optional(),
  })).min(1).max(100),
});
const OverrideBody = z.object({
  price: z.number().min(0).max(100000).optional().describe('Your price for this option (USD, or the multiplier for types). Omit to use the platform price'),
  description: z.string().trim().max(500).optional().describe('Your own description. Omit to use the platform text'),
  included: z.array(z.string().trim().min(1).max(120)).max(20).optional().describe('Your own included list. Omit to use the platform list'),
  durationLabel: z.string().trim().max(40).optional().describe('e.g. 1-1.5 hours'),
  examples: z.string().trim().max(300).optional().describe('e.g. example car models'),
  enabled: z.boolean().optional().describe('false = you do not offer this option (default true)'),
});

/**
 * Vendor-set prices and text. The platform (admin) sets the defaults; a vendor may override any option for its own store.
 * A PUT replaces the vendor's override of that option: fields you leave out fall back to the platform default.
 */
export const vendorPricingRoutes: AppPlugin = async (app) => {
  for (const hook of vendorGuard) app.addHook('preValidation', hook);
  const base = { tags: ['Vendor: Pricing'], security: bearer };
  const effective = async (vendorId: string, slug: Slug) => {
    const [byVendor, s] = await Promise.all([loadVendorRules(slug, [vendorId]), getSettings()]);
    return describePricing(slug, byVendor.get(vendorId) ?? [], s.platformFee, s.taxRate);
  };

  app.get('/vendor/pricing/:category', {
    schema: {
      ...base,
      summary: 'My options for a category (platform defaults with my overrides)',
      description: 'Each option shows `value` (my price), `platformValue`, `customized` and `enabled`. Only categories your store offers can be changed.',
      params: CategoryParams,
      response: { 200: PricingDto, ...errors(400, 401, 403, 404) },
    },
  }, async (req) => effective(req.vendorId!, req.params.category as Slug));

  app.put('/vendor/pricing/:category', {
    schema: {
      ...base,
      summary: 'Set several options at once (price and/or on-off)',
      description:
        'Each item names the screen field (`cleaningType`, `bedrooms`, `carType`, `serviceType`, `size`, `extras` ...), the option `key` and your `value` (price, or the multiplier) and/or `enabled`. ' +
        'Like the single-option PUT, an item replaces your override of that option (text fields fall back to the platform text).',
      params: CategoryParams,
      body: BulkBody,
      response: { 200: PricingDto, ...errors(400, 401, 403, 404) },
    },
  }, async (req) => {
    const slug = req.params.category as Slug;
    for (const o of req.body.overrides) {
      const ruleKey = o.field === 'base' ? 'base' : ruleKeyOf(slug, o.field, o.key);
      await scalar('fn_vendor_pricing_set', [req.vendorId, slug, ruleKey, o.value ?? null, null, null, null, null, o.enabled ?? null]);
    }
    return effective(req.vendorId!, slug);
  });

  app.put('/vendor/pricing/:category/:key', {
    schema: {
      ...base,
      summary: 'Set my price / description / included list / duration for one option, or switch it off',
      params: KeyParams,
      body: OverrideBody,
      response: { 200: PricingDto, ...errors(400, 401, 403, 404) },
    },
  }, async (req) => {
    const b = req.body;
    await scalar('fn_vendor_pricing_set', [
      req.vendorId, req.params.category, req.params.key, b.price ?? null, b.description ?? null, b.included ?? null,
      b.durationLabel ?? null, b.examples ?? null, b.enabled ?? null,
    ]);
    return effective(req.vendorId!, req.params.category as Slug);
  });

  app.delete('/vendor/pricing/:category/:key', {
    schema: { ...base, summary: 'Go back to the platform default for one option', params: KeyParams, response: { 200: MessageBody, ...errors(400, 401, 403, 404) } },
  }, async (req) => {
    await scalar('fn_vendor_pricing_reset', [req.vendorId, req.params.category, req.params.key]);
    return { message: 'Back to the platform default' };
  });
};
