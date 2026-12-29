import { authenticate, authorize } from '../../plugins/auth';
import type { AppPlugin } from '../../types/app';
import { adminBannerRoutes } from '../banners/routes';
import { adminCouponRoutes } from '../coupons/routes';
import { adminPaymentRoutes } from '../payments/routes';
import { adminReportRoutes } from '../reports/routes';
import { adminBookingRoutes } from './bookings.routes';
import { adminCatalogRoutes } from './catalog.routes';
import { adminFlowStepsRoutes } from './flow-steps.routes';
import { adminPeopleRoutes } from './people.routes';
import { adminPricingRoutes } from './pricing.routes';
import { adminQuoteRequestRoutes } from './quote-requests.routes';
import { adminSettingsRoutes } from './settings.routes';
import { adminServiceRequestRoutes } from './service-requests.routes';
import { adminVendorRoutes } from './vendors.routes';

/** Everything under /admin requires an authenticated user with role `admin`. */
export const adminRoutes: AppPlugin = async (app) => {
  app.addHook('preValidation', authenticate);
  app.addHook('preValidation', authorize('admin'));
  await app.register(adminVendorRoutes);
  await app.register(adminCatalogRoutes);
  await app.register(adminServiceRequestRoutes);
  await app.register(adminBookingRoutes);
  await app.register(adminPaymentRoutes);
  await app.register(adminCouponRoutes);
  await app.register(adminQuoteRequestRoutes);
  await app.register(adminPricingRoutes);
  await app.register(adminFlowStepsRoutes);
  await app.register(adminPeopleRoutes);
  await app.register(adminSettingsRoutes);
  await app.register(adminBannerRoutes);
  await app.register(adminReportRoutes);
};
