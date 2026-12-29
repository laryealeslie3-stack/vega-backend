import { z } from 'zod';
import { one, rows, scalar } from '../../db/pg';
import { bearer, errors } from '../../schemas/common';
import { AdminDashboardDto } from '../../schemas/booking';
import type { AppPlugin } from '../../types/app';
import { AppError } from '../../utils/errors';
import { getSettings } from '../bookings/mapper';

const validZone = (tz: string) => {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
};

/** No place has a higher sales tax: 8.25 instead of 0.0825 is a mistake */
const TaxRate = z.number().min(0).max(0.5, 'The tax cannot be more than 50%');

const SettingsDto = z.object({
  taxRate: z.number().describe('Sales tax of the cities without a rate of their own (see `/admin/taxes`), 0.08 = 8%'),
  commissionPct: z.number().describe('Commission in percent of the service price, for vendors without a rate of their own'),
  serviceBoySharePct: z.number().describe('Share of the vendor net (after commission) paid to the service boy who did the job; 0 = the platform does not pay service boys'),
  cancellationWindowHours: z.number(),
  bookingExpiryMinutes: z.number(),
  timezone: z.string().describe('IANA time zone used for slots and "today"'),
  bookingSlots: z.array(z.string()).describe('Start times offered each day, HH:mm'),
  supportEmail: z.string().nullable(),
  supportPhone: z.string().nullable(),
  hiddenWords: z.array(z.string()).describe('Become ***** in chat messages and reviews'),
});
const SettingsBody = z.object({
  taxRate: TaxRate.optional(),
  commissionPct: z.number().min(0).max(100).optional(),
  serviceBoySharePct: z.number().min(0).max(100).optional(),
  cancellationWindowHours: z.number().int().min(0).max(720).optional(),
  bookingExpiryMinutes: z.number().int().min(1).max(10080).optional(),
  timezone: z.string().trim().min(1).max(60).refine(validZone, 'Unknown time zone').optional(),
  bookingSlots: z.array(z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:mm')).min(1).max(48).optional(),
  supportEmail: z.union([z.literal(''), z.string().trim().email().max(200)]).optional().describe('Empty = no email address'),
  supportPhone: z.string().trim().max(30).optional().describe('Empty = no phone number'),
  hiddenWords: z.array(z.string().trim().min(2).max(40)).max(300).optional().describe('Whole words, small and capital letters are the same'),
});

const KEYS: Record<keyof z.infer<typeof SettingsBody>, string> = {
  taxRate: 'tax_rate', commissionPct: 'commission_pct', serviceBoySharePct: 'service_boy_share_pct', cancellationWindowHours: 'cancellation_window_h',
  bookingExpiryMinutes: 'booking_expiry_min', timezone: 'timezone', bookingSlots: 'booking_slots', supportEmail: 'support_email', supportPhone: 'support_phone',
  hiddenWords: 'hidden_words',
};

const load = async () => {
  const m = Object.fromEntries((await rows<{ key: string; value: unknown }>('fn_platform_settings')).map((r) => [r.key, r.value]));
  const s = await getSettings();
  return {
    taxRate: s.taxRate,
    commissionPct: s.commissionPct,
    serviceBoySharePct: Number(m.service_boy_share_pct ?? 0),
    cancellationWindowHours: Number(m.cancellation_window_h ?? 24),
    bookingExpiryMinutes: Number(m.booking_expiry_min ?? 30),
    timezone: s.timezone,
    bookingSlots: (m.booking_slots as string[] | undefined) ?? [],
    supportEmail: (m.support_email as string | undefined) || null,
    supportPhone: (m.support_phone as string | undefined) || null,
    hiddenWords: (m.hidden_words as string[] | undefined) ?? [],
  };
};

const TaxesDto = z.object({
  defaultRate: z.number().describe('For every city without a rate of its own; change it with `taxRate` of `PUT /admin/settings`'),
  cities: z.array(z.object({
    city: z.string(), state: z.string(),
    rate: z.number().nullable().describe('0.0825 = 8.25%; null = the default'),
    areas: z.number().describe('Service areas in this city'),
  })),
});
const CityTaxBody = z.object({
  city: z.string().trim().min(1, 'Please enter the city').max(80),
  state: z.string().trim().min(1, 'Please enter the state').max(80).describe('TX and Texas are the same'),
  rate: TaxRate.nullable().describe('0.0825 = 8.25%; null = back to the default'),
});

const loadTaxes = async () => ({ defaultRate: (await getSettings()).taxRate, cities: await rows('fn_tax_cities') });

/** How customers, vendors and service boys reach the team */
export const supportContacts = async () => {
  const { supportEmail, supportPhone } = await load();
  return { email: supportEmail, phone: supportPhone };
};

/** Admin dashboard figures and platform settings. */
export const adminSettingsRoutes: AppPlugin = async (app) => {
  const base = { tags: ['Admin: Settings'], security: bearer };

  app.get('/admin/dashboard/stats', {
    schema: {
      ...base,
      summary: 'Home screen figures (totals, today, last 7 days, revenue, growth)',
      description: 'Revenue counts completed bookings only (gross, USD). Growth compares the last 7 days with the 7 days before.',
      response: { 200: AdminDashboardDto, ...errors(401, 403) },
    },
  }, async () => one('fn_admin_dashboard_stats', [(await getSettings()).timezone]));

  app.get('/admin/settings', {
    schema: { ...base, summary: 'Platform settings', response: { 200: SettingsDto, ...errors(401, 403) } },
  }, load);

  app.put('/admin/settings', {
    schema: {
      ...base,
      summary: 'Update platform settings (send only what changes)',
      description: 'Tax and slots apply to new quotes and bookings immediately; existing bookings keep their price.',
      body: SettingsBody,
      response: { 200: SettingsDto, ...errors(400, 401, 403) },
    },
  }, async (req) => {
    const entries = Object.entries(req.body).filter(([, v]) => v !== undefined) as [keyof typeof KEYS, unknown][];
    if (entries.length === 0) throw new AppError(400, 'VALIDATION_ERROR', 'Send at least one setting to change');
    for (const [k, v] of entries) await scalar('fn_platform_setting_set', [req.auth!.id, KEYS[k], JSON.stringify(v)]);
    return load();
  });

  app.get('/admin/taxes', {
    schema: {
      ...base,
      summary: 'Sales tax of each city',
      description: 'Every city with a service area, and the ones with a rate of their own. Customers pay the tax of the city of the service address.',
      response: { 200: TaxesDto, ...errors(401, 403) },
    },
  }, loadTaxes);

  app.put('/admin/taxes', {
    schema: {
      ...base,
      summary: 'Set the sales tax of a city',
      description: 'Counts for all service areas of the city, from the next booking on; existing bookings keep their tax.',
      body: CityTaxBody,
      response: { 200: TaxesDto, ...errors(400, 401, 403) },
    },
  }, async (req) => {
    await scalar('fn_city_tax_set', [req.auth!.id, req.body.city, req.body.state, req.body.rate]);
    return loadTaxes();
  });
};
