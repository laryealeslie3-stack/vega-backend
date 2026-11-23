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

const SettingsDto = z.object({
  platformFee: z.number().describe('USD added to every booking'),
  taxRate: z.number().describe('0.08 = 8%'),
  commissionPct: z.number().describe('Default platform commission in percent (recorded per vendor on approval; not applied to payouts yet)'),
  serviceBoySharePct: z.number().describe('Share of the vendor net (after commission) paid to the service boy who did the job; 0 = the platform does not pay service boys'),
  cancellationWindowHours: z.number(),
  bookingExpiryMinutes: z.number(),
  timezone: z.string().describe('IANA time zone used for slots and "today"'),
  bookingSlots: z.array(z.string()).describe('Start times offered each day, HH:mm'),
  supportEmail: z.string().nullable(),
  supportPhone: z.string().nullable(),
});
const SettingsBody = z.object({
  platformFee: z.number().min(0).max(1000).optional(),
  taxRate: z.number().min(0).max(1).optional(),
  commissionPct: z.number().min(0).max(100).optional(),
  serviceBoySharePct: z.number().min(0).max(100).optional(),
  cancellationWindowHours: z.number().int().min(0).max(720).optional(),
  bookingExpiryMinutes: z.number().int().min(1).max(10080).optional(),
  timezone: z.string().trim().min(1).max(60).refine(validZone, 'Unknown time zone').optional(),
  bookingSlots: z.array(z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:mm')).min(1).max(48).optional(),
  supportEmail: z.string().email().max(200).optional(),
  supportPhone: z.string().trim().max(30).optional(),
});

const KEYS: Record<keyof z.infer<typeof SettingsBody>, string> = {
  platformFee: 'platform_fee', taxRate: 'tax_rate', commissionPct: 'commission_pct', serviceBoySharePct: 'service_boy_share_pct', cancellationWindowHours: 'cancellation_window_h',
  bookingExpiryMinutes: 'booking_expiry_min', timezone: 'timezone', bookingSlots: 'booking_slots', supportEmail: 'support_email', supportPhone: 'support_phone',
};

const load = async () => {
  const m = Object.fromEntries((await rows<{ key: string; value: unknown }>('fn_platform_settings')).map((r) => [r.key, r.value]));
  const s = await getSettings();
  return {
    platformFee: s.platformFee,
    taxRate: s.taxRate,
    commissionPct: Number(m.commission_pct ?? 15),
    serviceBoySharePct: Number(m.service_boy_share_pct ?? 0),
    cancellationWindowHours: Number(m.cancellation_window_h ?? 24),
    bookingExpiryMinutes: Number(m.booking_expiry_min ?? 30),
    timezone: s.timezone,
    bookingSlots: (m.booking_slots as string[] | undefined) ?? [],
    supportEmail: (m.support_email as string | undefined) ?? null,
    supportPhone: (m.support_phone as string | undefined) ?? null,
  };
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
      description: 'Fee, tax and slots apply to new quotes and bookings immediately; existing bookings keep their price.',
      body: SettingsBody,
      response: { 200: SettingsDto, ...errors(400, 401, 403) },
    },
  }, async (req) => {
    const entries = Object.entries(req.body).filter(([, v]) => v !== undefined) as [keyof typeof KEYS, unknown][];
    if (entries.length === 0) throw new AppError(400, 'VALIDATION_ERROR', 'Send at least one setting to change');
    for (const [k, v] of entries) await scalar('fn_platform_setting_set', [req.auth!.id, KEYS[k], JSON.stringify(v)]);
    return load();
  });
};
