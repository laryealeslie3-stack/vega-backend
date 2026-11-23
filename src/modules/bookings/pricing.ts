import { rows } from '../../db/pg';
import { AppError } from '../../utils/errors';

/**
 * Pricing engine (USD). Rules live in the pricing_rules table (seeded from pricing.ts, editable), versioned.
 *   servicePrice = round(base * multiplier + sum(surcharges) + sum(extras))
 *   subtotal     = servicePrice + platform fee
 *   tax          = round2(subtotal * tax rate)
 *   total        = round(subtotal + tax)          (same rounding as getPriceBreakdown in pricing.ts)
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

// API field -> rule group, per category. `multiplier` = the group whose option multiplies the base.
const FLOWS: Record<Slug, { fields: Record<string, string>; multiplier: string }> = {
  home: { fields: { cleaningType: 'cleaning_type', bedrooms: 'bedrooms', bathrooms: 'bathrooms', footage: 'footage' }, multiplier: 'cleaning_type' },
  car: { fields: { carType: 'car_type', serviceType: 'service_type' }, multiplier: 'service_type' },
  office: { fields: { size: 'size', serviceType: 'service_type' }, multiplier: 'service_type' },
};

export type Selections = Record<string, unknown> & { extras?: string[] };

export interface Quote {
  categoryId: string;
  categoryName: string;
  category: Slug;
  currency: 'USD';
  serviceName: string;
  serviceDetails: string;
  servicePrice: number;
  platformFee: number;
  tax: number;
  total: number;
  pricingVersion: number;
  lines: { kind: 'base' | 'surcharge' | 'extra' | 'fee' | 'tax'; label: string; amount: number }[];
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

export function computeQuote(slug: Slug, selections: Selections, rules: RuleRow[], fee: number, taxRate: number): Quote {
  const flow = FLOWS[slug];
  const byKey = new Map(rules.map((r) => [r.ruleKey, r]));
  const base = byKey.get('base');
  if (!base) throw new AppError(500, 'PRICING_MISCONFIGURED', 'Pricing for this service is not configured');

  const pick = (group: string, value: unknown, field: string): RuleRow => {
    const rule = typeof value === 'string' ? byKey.get(`${group}.${value}`) : undefined;
    if (!rule) throw new AppError(400, 'INVALID_OPTION', `Unknown ${field} option: ${String(value)}`);
    if (rule.requiresQuote) throw new AppError(400, 'QUOTE_REQUIRED', `${rule.label} needs a custom quote`);
    if (rule.isEnabled === false) throw new AppError(409, 'OPTION_UNAVAILABLE', `This vendor does not offer: ${rule.label}`);
    return rule;
  };

  let multiplier = 1;
  let serviceName = '';
  const surcharges: RuleRow[] = [];
  const detailLabels: string[] = [];
  for (const [field, group] of Object.entries(flow.fields)) {
    const rule = pick(group, selections[field], field);
    if (group === flow.multiplier) {
      multiplier = rule.value;
      serviceName = rule.label;
    } else {
      surcharges.push(rule);
      detailLabels.push(rule.label);
    }
  }

  const extraKeys = [...new Set(selections.extras ?? [])];
  const extras = extraKeys.map((k) => {
    const rule = byKey.get(`extra.${k}`);
    if (!rule) throw new AppError(400, 'INVALID_OPTION', `Unknown extra: ${k}`);
    if (rule.isEnabled === false) throw new AppError(409, 'OPTION_UNAVAILABLE', `This vendor does not offer: ${rule.label}`);
    return rule;
  });

  const baseAmount = Math.round(base.value * multiplier);
  const servicePrice = Math.round(base.value * multiplier + surcharges.reduce((a, r) => a + r.value, 0) + extras.reduce((a, r) => a + r.value, 0));
  const subtotal = servicePrice + fee;
  const tax = round2(subtotal * taxRate);
  const total = Math.round(subtotal + tax);

  const lines: Quote['lines'] = [{ kind: 'base', label: serviceName, amount: baseAmount }];
  for (const r of surcharges) if (r.value > 0) lines.push({ kind: 'surcharge', label: r.label, amount: r.value });
  for (const r of extras) lines.push({ kind: 'extra', label: r.label, amount: r.value });
  lines.push({ kind: 'fee', label: 'Platform fee', amount: fee }, { kind: 'tax', label: 'Tax', amount: tax });

  const details = [detailLabels.join(', '), extras.length ? `Extras: ${extras.map((e) => e.label).join(', ')}` : ''].filter(Boolean).join(' • ');

  return {
    categoryId: base.categoryId,
    categoryName: base.categoryName,
    category: slug,
    currency: 'USD',
    serviceName,
    serviceDetails: details,
    servicePrice,
    platformFee: fee,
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
  return {
    category: slug,
    categoryId: base.categoryId,
    categoryName: base.categoryName,
    currency: 'USD' as const,
    serviceBase: base.value,
    platformFee: fee,
    taxRate,
    pricingVersion: base.version,
    fields: [...groups.values()],
  };
}
