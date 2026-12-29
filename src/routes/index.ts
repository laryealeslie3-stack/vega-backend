import { adminRoutes } from '../modules/admin';
import { authRoutes } from '../modules/auth/routes';
import { bannerRoutes } from '../modules/banners/routes';
import { bookingRoutes } from '../modules/bookings/routes';
import { chatRoutes } from '../modules/chat/routes';
import { catalogRoutes } from '../modules/catalog/routes';
import { customerRoutes } from '../modules/customer/routes';
import { notificationRoutes } from '../modules/notifications/routes';
import { couponRoutes } from '../modules/coupons/routes';
import { paymentRoutes } from '../modules/payments/routes';
import { placeRoutes } from '../modules/places/routes';
import { reportRoutes } from '../modules/reports/routes';
import { serviceBoyJobRoutes } from '../modules/service-boy/jobs.routes';
import { serviceBoyRoutes } from '../modules/service-boy/routes';
import { uploadRoutes } from '../modules/uploads/routes';
import { userRoutes } from '../modules/users/routes';
import { vendorRoutes } from '../modules/vendors';
import type { AppPlugin } from '../types/app';

/** Single place that lists every API module. Mounted under /api/v1 by app.ts. */
export const apiRoutes: AppPlugin = async (api) => {
  await api.register(authRoutes);
  await api.register(userRoutes);
  await api.register(catalogRoutes);
  await api.register(bannerRoutes);
  await api.register(bookingRoutes);
  await api.register(couponRoutes);
  await api.register(paymentRoutes);
  await api.register(placeRoutes);
  await api.register(customerRoutes);
  await api.register(vendorRoutes);
  await api.register(serviceBoyRoutes);
  await api.register(serviceBoyJobRoutes);
  await api.register(notificationRoutes);
  await api.register(chatRoutes);
  await api.register(reportRoutes);
  await api.register(uploadRoutes);
  await api.register(adminRoutes);
};
