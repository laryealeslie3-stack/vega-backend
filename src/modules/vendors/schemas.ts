import { z } from 'zod';
import { VendorBalanceDto } from '../payments/routes';
import { uuid } from '../../schemas/common';

// Validation messages are the app's own alert texts (auth/vendor-register.tsx, vendor/add-service-request.tsx).

const years = z
  .union([z.number().int().min(0).max(100), z.string().regex(/^\d{1,3}$/, 'Years in business must be a number')])
  .optional();

/** Vendor self-registration: exactly the 4-step form on auth/vendor-register.tsx */
export const VendorApplyBody = z.object({
  // Step 1 - Personal information
  ownerName: z.string().trim().min(1, 'Please enter your full name').max(100),
  email: z.string().email('Please enter a valid email address'),
  phone: z.string().trim().min(10, 'Please enter a valid phone number').max(20),
  password: z.string().min(6, 'Password must be at least 6 characters').max(128),
  // Step 2 - Business details
  businessName: z.string().trim().min(1, 'Please enter your business name').max(150),
  businessDescription: z.string().trim().min(20, 'Please provide a description of at least 20 characters').max(500),
  yearsInBusiness: years.describe('Optional'),
  licenseNumber: z.string().trim().max(60).optional().describe('License/Registration number (optional)'),
  // Step 3 - Service categories
  categoryIds: z.array(uuid).min(1, 'Please select at least one service category').max(50),
  // Step 4 - Serviceable areas: pick existing ones, or propose a new one when the list has none for you
  areaIds: z.array(uuid).max(100).optional(),
  serviceArea: z.object({
    name: z.string().trim().min(1).max(100),
    city: z.string().trim().min(1).max(80),
    state: z.string().trim().min(1).max(80),
    pincode: z.string().trim().max(12).optional(),
    coordinates: z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) }).optional(),
    radius: z.number().positive().max(500).optional(),
  }).optional().describe('Used only when `areaIds` is empty. The area is created inactive; it goes live when an admin approves the vendor'),
}).refine((b) => (b.areaIds?.length ?? 0) > 0 || b.serviceArea, { message: 'Please select at least one serviceable area', path: ['areaIds'] });

export const ProfileBody = z.object({
  businessName: z.string().trim().min(1).max(150).optional(),
  ownerName: z.string().trim().min(1).max(100).optional(),
  phone: z.string().trim().min(10).max(20).optional(),
  description: z.string().trim().max(500).optional(),
  yearsInBusiness: years,
  operatingHours: z.string().trim().max(100).optional().describe('Free text, e.g. "8 AM - 8 PM"'),
});

export const VendorChangePasswordBody = z.object({
  currentPassword: z.string().min(1),
  newPassword: z.string().min(6, 'Password must be at least 6 characters').max(128),
});

export const LocationAddBody = z.object({
  name: z.string().trim().min(1).max(120),
  city: z.string().trim().min(1).max(80),
  state: z.string().trim().min(1).max(80),
  pincode: z.string().trim().max(12).optional(),
  coordinates: z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) }).optional(),
  radius: z.number().positive().max(500).optional().describe('Service radius in miles'),
});
export const LocationUpdateBody = z.object({ serviceRadius: z.number().positive().max(500).optional() });

const OptionPrice = z.object({
  field: z.string().trim().min(1).max(40).describe('Screen field, e.g. cleaningType, carType, size, extras'),
  key: z.string().trim().min(1).max(40).describe('Option key within the field'),
  price: z.number().min(0).max(100000).optional().describe('Price for this option (USD, or the multiplier). Omit to keep the standard price'),
  enabled: z.boolean().optional().describe('false = not offered with this service. Extras are only offered with true'),
});
export const ServicePricingBody = z.object({
  price: z.number().positive('Please enter a valid price.').max(100000).optional().describe('Price of the service (its cheapest option), USD'),
  overrides: z.array(OptionPrice).max(100).default([]).describe('Only the options to change. An item without price and enabled goes back to the standard price'),
});

/** vendor "Add New Service" screen (vendor/add-service-request.tsx) */
export const ServiceRequestBody = z.object({
  categoryId: uuid.describe('Please select a service category'),
  serviceName: z.string().trim().min(1, 'Please enter a service name.').max(150),
  description: z.string().trim().min(1, 'Please enter a service description.').max(2000),
  price: z.number().positive('Please enter a valid price.').max(100000).describe('USD'),
  duration: z.number().int().positive('Please enter a valid duration.').max(1440).describe('Minutes'),
  areaIds: z.array(uuid).max(100).optional().describe("Must be among the vendor's own areas (GET /vendor/locations)"),
  pricingOverrides: z.array(OptionPrice).max(100).optional().describe('Own prices for the booking options of this service; choices left out keep the standard price, extras left out are not offered'),
  locationIds: z.array(uuid).max(100).optional().describe('Alias of areaIds (the app calls areas locations)'),
}).refine((b) => (b.areaIds ?? b.locationIds ?? []).length > 0, { message: 'Please select at least one service area.', path: ['areaIds'] });
export const EarningsQuery = z.object({ period: z.enum(['today', 'week', 'month', 'all']).default('month').describe('week = the last 7 days, month = this calendar month') });
const EarningDay = z.object({ day: z.string().describe('YYYY-MM-DD'), jobs: z.number(), amount: z.number() });
export const VendorEarningsDto = z.object({
  period: z.enum(['today', 'week', 'month', 'all']),
  gross: z.number().describe('Service prices of completed jobs (USD, before tax)'),
  platformCut: z.number().describe('Platform commission'),
  serviceBoyAmount: z.number().describe('Share paid to service boys (0 unless the platform sets one)'),
  net: z.number().describe('What the vendor keeps'),
  jobs: z.number(),
  pending: z.number().describe('Net not paid out yet'),
  days: z.array(EarningDay),
  balance: VendorBalanceDto,
});
export const DocumentBody = z.object({
  url: z.string().url().max(500).describe('The `url` returned by POST /uploads'),
  docType: z.string().trim().max(60).optional().describe('e.g. licence, insurance'),
});
export const DocumentDto = z.object({ id: z.string(), url: z.string(), docType: z.string().nullable(), createdAt: z.string() });
export const ServiceUpdateBody = z.object({
  name: z.string().trim().min(1).max(150).optional(),
  description: z.string().trim().min(1).max(2000).optional(),
  price: z.number().positive().max(100000).optional().describe('USD'),
  duration: z.number().int().positive().max(1440).optional().describe('Minutes'),
  areaIds: z.array(uuid).min(1).max(100).optional().describe("Among the vendor's own areas"),
});
export const ServiceRequestsQuery = z.object({ status: z.enum(['pending', 'approved', 'rejected']).optional() });

export const BoyCreateBody = z.object({
  name: z.string().trim().min(1).max(100),
  email: z.string().email(),
  phone: z.string().trim().min(5).max(20),
});
export const BoyUpdateBody = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  phone: z.string().trim().min(5).max(20).optional(),
  status: z.enum(['active', 'inactive']).optional(),
});
export const BoysQuery = z.object({ status: z.string().optional(), q: z.string().trim().max(100).optional() });
