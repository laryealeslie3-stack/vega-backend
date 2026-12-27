import { rows } from '../../db/pg';
import { AppError } from '../../utils/errors';

/**
 * Pricing engine (USD). Rules live in the pricing_rules table (seeded from pricing.ts, editable), versioned.
 *   home   : servicePrice = round(base * cleaningMultiplier + surcharges + extras)
 *   car    : servicePrice = round(servicePrice(fixed per service) * carTypeMultiplier) + extras
 *   office : servicePrice = round((sizePrice(fixed) + restroomSurcharge) * serviceMultiplier) + extras
 *            restroomSurcharge = max(0, restrooms - included) * perExtraRestroom   (rules restroom.included / restroom.extra)
 *   subtotal     = servicePrice + platform fee - coupon discount
 *   tax          = round2(subtotal * tax rate)
 *   total        = subtotal + tax                (exact, in cents: this is what the card is charged)
 */
export type Slug = 'home' | 'car' | 'office';

export interface RuleRow {
  categoryId: string;
  categoryName: string;
  ruleKey: string;
  label: string;
  ruleType: 'fixed' | 'multiplier' | 'surcharge';
  value: number;
  requiresQuote: boolean;
  version: number;
  description?: string | null;
  included?: string[];
  durationLabel?: string | null;
  examples?: string | null;
  /** vendor rules only: false = the vendor does not offer this option */
  isEnabled?: boolean;
  /** vendor rules only */
  platformValue?: number;
  isCustomized?: boolean;
  /** admin view */
  isActive?: boolean;
  sortOrder?: number;
}

export interface VendorRuleRow extends RuleRow {
  vendorId: string;
}

// API field -> rule group, per category.
//   home  : cleaning_type multiplies the base; the other groups add surcharges
//   car   : service_type carries the fixed price, car_type the multiplier
//   office: size carries the fixed price, service_type the multiplier, `restrooms` adds a surcharge
const FLOWS: Record<Slug, { fields: Record<string, string> }> = {
  home: { fields: { cleaningType: 'cleaning_type', bedrooms: 'bedrooms', bathrooms: 'bathrooms', footage: 'footage' } },
  car: { fields: { carType: 'car_type', serviceType: 'service_type' } },
  office: { fields: { size: 'size', serviceType: 'service_type' } },
};

/** Rule key of an option from the API field + option key, e.g. ('home', 'cleaningType', 'deep') -> 'cleaning_type.deep'. */
export function ruleKeyOf(slug: Slug, field: string, key: string): string {
  if (field === 'extras') return `extra.${key}`;
  const group = FLOWS[slug].fields[field];
  if (!group) throw new AppError(400, 'INVALID_OPTION', `Unknown field: ${field}`);
  return `${group}.${key}`;
}

export type Selections = Record<string, unknown> & { extras?: string[]; restrooms?: number };

export interface Quote {
  categoryId: string;
  categoryName: string;
  /** `service` = a vendor service in a category without a booking flow (fixed price) */
  category: Slug | 'service';
  currency: 'USD';
  serviceName: string;
  serviceDetails: string;
  servicePrice: number;
  platformFee: number;
  /** Taken off by a coupon, before tax. Vega pays for it: the vendor's share is counted from servicePrice. */
  discount: number;
  couponCode?: string;
  tax: number;
  total: number;
  pricingVersion: number;
  lines: { kind: 'base' | 'surcharge' | 'extra' | 'discount' | 'fee' | 'tax'; label: string; amount: number }[];
}

export async function loadRules(slug: Slug): Promise<RuleRow[]> {
  const rules = await rows<RuleRow>('fn_pricing_for_slug', [slug]);
  if (rules.length === 0) throw new AppError(404, 'NOT_FOUND', 'This service is not available for booking');
  return rules;
}

/** Effective rules (vendor override, else platform default) for several vendors, grouped by vendor id */
export async function loadVendorRules(slug: Slug, vendorIds: string[]): Promise<Map<string, RuleRow[]>> {
  const map = new Map<string, RuleRow[]>();
  if (vendorIds.length === 0) return map;
  for (const r of await rows<VendorRuleRow>('fn_vendor_effective_pricing', [slug, vendorIds])) {
    if (!map.has(r.vendorId)) map.set(r.vendorId, []);
    map.get(r.vendorId)!.push(r);
  }
  return map;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

export function totals(servicePrice: number, fee: number, taxRate: number, discount = 0) {
  const subtotal = round2(servicePrice + fee - discount);
  const tax = round2(subtotal * taxRate);
  return { tax, total: round2(subtotal + tax) };
}

/** The same quote with a coupon */
export function withCoupon(quote: Quote, coupon: { code: string; discount: number }, taxRate: number): Quote {
  const { tax, total } = totals(quote.servicePrice, quote.platformFee, taxRate, coupon.discount);
  const lines = quote.lines.flatMap((l): Quote['lines'] =>
    l.kind === 'fee' ? [{ kind: 'discount', label: `Coupon ${coupon.code}`, amount: -coupon.discount }, l] : [l.kind === 'tax' ? { ...l, amount: tax } : l]);
  return { ...quote, discount: coupon.discount, couponCode: coupon.code, tax, total, lines };
}

export function computeQuote(slug: Slug, selections: Selections, rules: RuleRow[], fee: number, taxRate: number): Quote {
  const flow = FLOWS[slug];
  const byKey = new Map(rules.map((r) => [r.ruleKey, r]));
  const base = byKey.get('base');
  if (!base) throw new AppError(500, 'PRICING_MISCONFIGURED', 'Pricing for this service is not configured');

  const pick = (group: string, value: unknown, field: string): RuleRow => {
    const rule = typeof value === 'string' || typeof value === 'number' ? byKey.get(`${group}.${String(value)}`) : undefined;
    if (!rule) throw new AppError(400, 'INVALID_OPTION', `Unknown ${field} option: ${String(value)}`);
    if (rule.requiresQuote) throw new AppError(400, 'QUOTE_REQUIRED', `${rule.label} needs a custom quote`);
    if (rule.isEnabled === false) throw new AppError(409, 'OPTION_UNAVAILABLE', `This vendor does not offer: ${rule.label}`);
    return rule;
  };

  const chosen: Record<string, RuleRow> = {};
  for (const [field, group] of Object.entries(flow.fields)) chosen[group] = pick(group, selections[field], field);

  const extraKeys = [...new Set(selections.extras ?? [])];
  const extras = extraKeys.map((k) => {
    const rule = byKey.get(`extra.${k}`);
    if (!rule) throw new AppError(400, 'INVALID_OPTION', `Unknown extra: ${k}`);
    if (rule.isEnabled === false) throw new AppError(409, 'OPTION_UNAVAILABLE', `This vendor does not offer: ${rule.label}`);
    return rule;
  });
  const extrasTotal = extras.reduce((a, r) => a + r.value, 0);

  let serviceName: string;
  let servicePrice: number;
  const detailLabels: string[] = [];
  const lines: Quote['lines'] = [];

  if (slug === 'home') {
    const mult = chosen.cleaning_type;
    const surcharges = Object.entries(chosen).filter(([g]) => g !== 'cleaning_type').map(([, r]) => r);
    serviceName = mult.label;
    for (const r of surcharges) detailLabels.push(r.label);
    servicePrice = Math.round(base.value * mult.value + surcharges.reduce((a, r) => a + r.value, 0) + extrasTotal);
    lines.push({ kind: 'base', label: serviceName, amount: Math.round(base.value * mult.value) });
    for (const r of surcharges) if (r.value > 0) lines.push({ kind: 'surcharge', label: r.label, amount: r.value });
  } else if (slug === 'car') {
    const service = chosen.service_type;
    const carType = chosen.car_type;
    serviceName = service.label;
    detailLabels.push(carType.label);
    const priced = Math.round(service.value * carType.value);
    servicePrice = priced + extrasTotal;
    lines.push({ kind: 'base', label: serviceName, amount: service.value });
    if (priced > service.value) lines.push({ kind: 'surcharge', label: carType.label, amount: priced - service.value });
  } else {
    const size = chosen.size;
    const service = chosen.service_type;
    const included = byKey.get('restroom.included')?.value ?? 2;
    const perExtra = byKey.get('restroom.extra')?.value ?? 0;
    const restrooms = selections.restrooms ?? included;
    const extraRestrooms = Math.max(0, restrooms - included);
    serviceName = service.label;
    detailLabels.push(size.label);
    if (extraRestrooms > 0) detailLabels.push(`${restrooms} restrooms`);
    servicePrice = Math.round((size.value + extraRestrooms * perExtra) * service.value) + extrasTotal;
    lines.push({ kind: 'base', label: serviceName, amount: Math.round((size.value + extraRestrooms * perExtra) * service.value) });
  }

  for (const r of extras) lines.push({ kind: 'extra', label: r.label, amount: r.value });
  const { tax, total } = totals(servicePrice, fee, taxRate);
  lines.push({ kind: 'fee', label: 'Platform fee', amount: fee }, { kind: 'tax', label: 'Tax', amount: tax });

  const details = [detailLabels.join(', '), extras.length ? `Extras: ${extras.map((e) => e.label).join(', ')}` : ''].filter(Boolean).join(' \u2022 ');

  return {
    categoryId: base.categoryId,
    categoryName: base.categoryName,
    category: slug,
    currency: 'USD',
    serviceName,
    serviceDetails: details,
    servicePrice,
    platformFee: fee,
    discount: 0,
    tax,
    total,
    pricingVersion: base.version,
    lines,
  };
}

/** Options the app renders for a category (so prices come from the server, not from screen constants). */
export function describePricing(slug: Slug, rules: RuleRow[], fee: number, taxRate: number) {
  const flow = FLOWS[slug];
  const fieldByGroup = Object.fromEntries(Object.entries(flow.fields).map(([f, g]) => [g, f]));
  const groups = new Map<string, { field: string; kind: 'single' | 'multiple'; required: boolean; options: unknown[] }>();
  for (const r of rules) {
    const [group, key] = r.ruleKey.split('.');
    if (!key) continue; // 'base'
    const field = group === 'extra' ? 'extras' : fieldByGroup[group];
    if (!field) continue;
    if (!groups.has(field)) groups.set(field, { field, kind: field === 'extras' ? 'multiple' : 'single', required: field !== 'extras', options: [] });
    groups.get(field)!.options.push({
      key,
      label: r.label,
      type: r.ruleType,
      value: r.value,
      requiresQuote: r.requiresQuote,
      description: r.description ?? null,
      included: r.included ?? [],
      durationLabel: r.durationLabel ?? null,
      examples: r.examples ?? null,
      ...(r.isEnabled === undefined ? {} : { enabled: r.isEnabled, platformValue: r.platformValue, customized: r.isCustomized }),
      ...(r.isActive === undefined ? {} : { active: r.isActive, sortOrder: r.sortOrder }),
    });
  }
  const base = rules.find((r) => r.ruleKey === 'base')!;
  const fields: unknown[] = [...groups.values()];
  const includedRestrooms = rules.find((r) => r.ruleKey === 'restroom.included');
  const extraRestroom = rules.find((r) => r.ruleKey === 'restroom.extra');
  if (slug === 'office' && includedRestrooms && extraRestroom) {
    fields.splice(fields.length - (groups.has('extras') ? 1 : 0), 0, {
      field: 'restrooms',
      kind: 'count',
      required: false,
      min: 1,
      max: 20,
      includedCount: includedRestrooms.value,
      extraPrice: extraRestroom.value,
      options: [],
    });
  }
  return {
    category: slug,
    categoryId: base.categoryId,
    categoryName: base.categoryName,
    currency: 'USD' as const,
    serviceBase: base.value,
    platformFee: fee,
    taxRate,
    pricingVersion: base.version,
    fields,
  };
}
