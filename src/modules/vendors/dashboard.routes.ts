import { z } from 'zod';
import { one, rows, scalar } from '../../db/pg';
import { bearer, errors } from '../../schemas/common';
import { BookingDto } from '../../schemas/booking';
import type { AppPlugin } from '../../types/app';
import { getSettings, toBooking } from '../bookings/mapper';
import { vendorGuard } from './guard';

const StoreBody = z.object({ isOpen: z.boolean().describe('true = "Accepting Bookings", false = "Not Accepting"') });

const StatsDto = z.object({
  isStoreOpen: z.boolean(),
  totalServices: z.number().describe('Live (approved) services — the "Active Services" card'),
  totalLocations: z.number(),
  totalServiceBoys: z.number().describe('Whole team — the "Team Members" card'),
  totalBookings: z.number(),
  pendingBookings: z.number().describe('Waiting for the vendor to accept — the alert and the tab badge'),
  completedBookings: z.number(),
  todayBookings: z.number().describe("Scheduled today, not cancelled — \"Today's Bookings\""),
  todayRevenue: z.number().describe('USD: what the vendor earns from the jobs completed today, the same as `net` of `GET /vendor/earnings?period=today`'),
  weekBookings: z.number().describe('Last 7 days including today (the Week tab)'),
  weekRevenue: z.number().describe('The same for the last 7 days'),
  totalRevenue: z.number().describe('The same for all jobs'),
  averageRating: z.number(),
  totalReviews: z.number(),
});

/** Vendor Home: store switch, stat cards, recent bookings */
export const vendorDashboardRoutes: AppPlugin = async (app) => {
  for (const hook of vendorGuard) app.addHook('preValidation', hook);
  const base = { tags: ['Vendor'], security: bearer };

  app.get('/vendor/stats', {
    schema: {
      ...base,
      summary: 'Stat cards of the Home screen',
      description: 'Revenue = totals of completed bookings (gross). "Today" and "week" follow the platform time zone setting. Growth percentages are not provided because the app does not define their baseline.',
      response: { 200: StatsDto, ...errors(401, 403) },
    },
  }, async (req) => one('fn_vendor_dashboard', [req.vendorId]));

  app.get('/vendor/dashboard', {
    schema: {
      ...base,
      summary: 'Home screen: stats + recent bookings',
      response: { 200: StatsDto.extend({ recentBookings: z.array(BookingDto) }), ...errors(401, 403) },
    },
  }, async (req) => {
    const [stats, recent, s] = await Promise.all([one('fn_vendor_dashboard', [req.vendorId]), rows('fn_vendor_recent_bookings', [req.vendorId, 5]), getSettings()]);
    return { ...stats, recentBookings: recent.map((r) => toBooking(r, s.timezone)) };
  });

  app.patch('/vendor/store-status', {
    schema: {
      ...base,
      summary: 'Open / close the store (the Home screen switch)',
      description: 'A closed store is not offered to customers and cannot receive new bookings; existing bookings continue.',
      body: StoreBody,
      response: { 200: z.object({ isStoreOpen: z.boolean() }), ...errors(400, 401, 403, 404) },
    },
  }, async (req) => ({ isStoreOpen: await scalar<boolean>('fn_vendor_set_store_open', [req.vendorId, req.body.isOpen]) }));
};
