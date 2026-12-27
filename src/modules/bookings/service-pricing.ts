import { one, rows } from '../../db/pg';
import { AppError, notFound } from '../../utils/errors';
import { computeQuote, loadVendorRules, ruleKeyOf, totals, type Quote, type RuleRow, type Selections, type Slug } from './pricing';

/**
 * Prices of one vendor service. The service's own price is what its cheapest option costs:
 *   home   : it replaces the category base (cleaning type multiplies it, the rest adds surcharges)
 *   car    : it is the price of the cheapest wash; the other washes keep their price difference
 *   office : it is the price of the smallest office; the other sizes keep their price difference
 * The vendor can then set any option of the service explicitly (`pricingOverrides`, by rule key).
 * Extras are only offered when the vendor switched them on for the service.
 * Services in a category without a booking flow are sold at their fixed price.
 */
export type ServiceOverrides = Record<string, { value?: number; enabled?: boolean }>;

export interface ServiceRow {
  id: string;
  vendorId: string;
  categoryId: string;
  categoryName: string;
  categoryKey: string | null;
  name: string;
  price: number;
  areaIds: string[];
  pricingOverrides: ServiceOverrides;
}

export interface OverrideInput {
  field: string;
  key: string;
  price?: number;
  enabled?: boolean;
}

const SLUGS: readonly string[] = ['home', 'car', 'office'];
export const flowOf = (categoryKey: string | null | undefined): Slug | null => (categoryKey && SLUGS.includes(categoryKey) ? (categoryKey as Slug) : null);

const FIXED_GROUP: Partial<Record<Slug, string>> = { car: 'service_type.', office: 'size.' };
const round2 = (n: number) => Math.round(n * 100) / 100;

/** A live service of an approved vendor, or 404. */
export async function loadService(id: string): Promise<ServiceRow> {
  const service = await one<ServiceRow>('fn_catalog_service', [id]);
  if (!service) throw notFound('This service is no longer available');
  return service;
}

/** The vendor's rules with the service price and the service's own option prices applied. */
export function applyService(slug: Slug, rules: RuleRow[], service: Pick<ServiceRow, 'price' | 'pricingOverrides'>): RuleRow[] {
  const group = FIXED_GROUP[slug];
  const inGroup = (r: RuleRow) => group !== undefined && r.ruleKey.startsWith(group) && !r.requiresQuote;
  const cheapest = Math.min(...rules.filter(inGroup).map((r) => r.value));
  const overrides = service.pricingOverrides ?? {};
  return rules.map((r) => {
    const own = overrides[r.ruleKey];
    const standard = r.ruleKey === 'base' ? service.price : inGroup(r) ? round2(r.value - cheapest + service.price) : r.value;
    return {
      ...r,
      value: own?.value ?? standard,
      platformValue: standard,
      isEnabled: own?.enabled ?? (r.ruleKey.startsWith('extra.') ? false : r.isEnabled ?? true),
      isCustomized: own?.value !== undefined || own?.enabled === false,
    };
  });
}

export async function loadServiceRules(slug: Slug, service: ServiceRow): Promise<RuleRow[]> {
  const rules = (await loadVendorRules(slug, [service.vendorId])).get(service.vendorId);
  if (!rules) throw notFound('This service is not available for booking');
  return applyService(slug, rules, service);
}

/** Lowest price a customer can get for the service (before fee and tax). */
export function startingPrice(slug: Slug, rules: RuleRow[]): number | null {
  const min = (prefix: string) => {
    const values = rules.filter((r) => r.ruleKey.startsWith(prefix) && !r.requiresQuote && r.isEnabled !== false).map((r) => r.value);
    return values.length ? Math.min(...values) : null;
  };
  const base = rules.find((r) => r.ruleKey === 'base')?.value ?? null;
  const parts = {
    home: () => [base, min('cleaning_type.'), min('bedrooms.'), min('bathrooms.'), min('footage.')],
    car: () => [min('service_type.'), min('car_type.')],
    office: () => [min('size.'), min('service_type.')],
  }[slug]();
  if (parts.some((p) => p === null)) return null;
  const [price, multiplier, ...surcharges] = parts as number[];
  return Math.round(price * multiplier + surcharges.reduce((a, b) => a + b, 0));
}

/** Adds what the customer screens need to catalogue rows: the bookable flow and the real "from" price. */
export async function withBookingInfo<T extends ServiceRow>(services: T[]) {
  const rulesBySlug = new Map<Slug, Map<string, RuleRow[]>>();
  const slugs = [...new Set(services.map((s) => flowOf(s.categoryKey)))].filter((s): s is Slug => s !== null);
  await Promise.all(slugs.map(async (slug) => {
    const vendorIds = [...new Set(services.filter((s) => s.categoryKey === slug).map((s) => s.vendorId))];
    rulesBySlug.set(slug, await loadVendorRules(slug, vendorIds));
  }));
  return services.map((s) => {
    const slug = flowOf(s.categoryKey);
    const rules = slug && rulesBySlug.get(slug)?.get(s.vendorId);
    const from = slug && rules ? startingPrice(slug, applyService(slug, rules, s)) : null;
    const { pricingOverrides: _internal, ...row } = s;
    return { ...row, categoryKey: slug, startingPrice: from ?? s.price };
  });
}

/** Quote of a chosen service: its own prices, under its own name. */
export function quoteService(service: ServiceRow, slug: Slug | null, selections: Selections, rules: RuleRow[], fee: number, taxRate: number): Quote {
  if (slug) {
    const q = computeQuote(slug, selections, rules, fee, taxRate);
    return { ...q, serviceName: service.name, serviceDetails: [q.serviceName, q.serviceDetails].filter(Boolean).join(', ') };
  }
  const { tax, total } = totals(service.price, fee, taxRate);
  return {
    categoryId: service.categoryId,
    categoryName: service.categoryName,
    category: 'service',
    currency: 'USD',
    serviceName: service.name,
    serviceDetails: '',
    servicePrice: service.price,
    platformFee: fee,
    discount: 0,
    tax,
    total,
    pricingVersion: 1,
    lines: [
      { kind: 'base', label: service.name, amount: service.price },
      { kind: 'fee', label: 'Platform fee', amount: fee },
      { kind: 'tax', label: 'Tax', amount: tax },
    ],
  };
}

/** Open vendors with a team and their live services of a category that a customer at this point can book */
export async function servicesNear(categoryId: string, location: { latitude: number; longitude: number }): Promise<ServiceRow[]> {
  const [services, open] = await Promise.all([
    rows<ServiceRow>('fn_catalog_services_near', [categoryId, null, location.latitude, location.longitude, null, 500, 0]),
    rows<{ id: string }>('fn_vendors_for_booking', [categoryId, null]),
  ]);
  const ids = new Set(open.map((v) => v.id));
  return services.filter((s) => ids.has(s.vendorId));
}

/** Merges the vendor's option prices into the stored overrides. An item without price and enabled goes back to the standard price. */
export function mergeOverrides(slug: Slug | null, rules: RuleRow[], current: ServiceOverrides, input: OverrideInput[]): ServiceOverrides {
  if (!slug) {
    if (input.length > 0) throw new AppError(400, 'INVALID_OPTION', 'Services in this category have one fixed price and no options');
    return {};
  }
  const merged: ServiceOverrides = { ...current };
  const byKey = new Map(rules.map((r) => [r.ruleKey, r]));
  for (const o of input) {
    const ruleKey = ruleKeyOf(slug, o.field, o.key);
    const rule = byKey.get(ruleKey);
    if (!rule) throw new AppError(400, 'INVALID_OPTION', `Unknown option: ${o.field} ${o.key}`);
    if (o.price !== undefined && rule.ruleType === 'multiplier' && o.price <= 0) throw new AppError(400, 'VALIDATION_ERROR', `The multiplier of ${rule.label} must be greater than 0`);
    if (o.price === undefined && o.enabled === undefined) delete merged[ruleKey];
    else {
      merged[ruleKey] = {
        ...merged[ruleKey],
        ...(o.price === undefined || rule.requiresQuote ? {} : { value: o.price }),
        ...(o.enabled === undefined ? {} : { enabled: o.enabled }),
      };
    }
  }
  // every required choice needs an option the customer can pick, otherwise the service could not be booked
  if (startingPrice(slug, applyService(slug, rules, { price: 0, pricingOverrides: merged })) === null) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Keep at least one option switched on in every required step');
  }
  return merged;
}
