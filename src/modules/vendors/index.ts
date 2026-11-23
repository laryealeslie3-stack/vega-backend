import type { AppPlugin } from '../../types/app';
import { vendorBookingRoutes } from './bookings.routes';
import { vendorDashboardRoutes } from './dashboard.routes';
import { vendorPortalRoutes } from './portal.routes';
import { vendorPricingRoutes } from './pricing.routes';
import { vendorPublicRoutes } from './public.routes';

export const vendorRoutes: AppPlugin = async (app) => {
  await app.register(vendorPublicRoutes);
  await app.register(vendorPortalRoutes);
  await app.register(vendorBookingRoutes);
  await app.register(vendorDashboardRoutes);
  await app.register(vendorPricingRoutes);
};
