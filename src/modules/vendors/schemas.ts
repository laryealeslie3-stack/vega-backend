import { z } from 'zod';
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
  // Step 4 - Serviceable areas
  areaIds: z.array(uuid).min(1, 'Please select at least one serviceable area').max(100),
});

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
  radius: z.number().positive().max(500).optional().describe('Service radius in km'),
});
export const LocationUpdateBody = z.object({ serviceRadius: z.number().positive().max(500).optional() });

/** vendor "Add New Service" screen (vendor/add-service-request.tsx) */
export const ServiceRequestBody = z.object({
  categoryId: uuid.describe('Please select a service category'),
  serviceName: z.string().trim().min(1, 'Please enter a service name.').max(150),
  description: z.string().trim().min(1, 'Please enter a service description.').max(2000),
  price: z.number().positive('Please enter a valid price.').max(100000).describe('USD'),
  duration: z.number().int().positive('Please enter a valid duration.').max(1440).describe('Minutes'),
  areaIds: z.array(uuid).max(100).optional().describe("Must be among the vendor's own areas (GET /vendor/locations)"),
  locationIds: z.array(uuid).max(100).optional().describe('Alias of areaIds (the app calls areas locations)'),
}).refine((b) => (b.areaIds ?? b.locationIds ?? []).length > 0, { message: 'Please select at least one service area.', path: ['areaIds'] });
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
