import { z } from 'zod';
import { uuid } from '../../schemas/common';

export const ReasonBody = z.object({ reason: z.string().trim().min(1).max(500).describe('Shown to the vendor') });
export const ApproveVendorBody = z.object({
  commissionRate: z.number().min(0).max(100).optional().describe('Percent of each booking Vega keeps from this vendor. Omit to use the platform default (recorded only; payouts are not built yet)'),
  notes: z.string().trim().max(500).optional().describe('Internal note, e.g. "Verified business license"'),
}).nullish();
export const OptionalReasonBody = z.object({ reason: z.string().trim().max(500).optional() }).nullish();
export const StatusBody = z.object({ status: z.enum(['active', 'inactive', 'suspended']) });

/** admin "Add New Vendor" screen (admin/add-vendor.tsx) */
export const AdminVendorCreateBody = z.object({
  ownerName: z.string().trim().min(1, 'Please enter the vendor owner name').max(100),
  email: z.string().email('Please enter a valid email address'),
  phone: z.string().trim().min(10, 'Please enter a valid phone number').max(20),
  businessName: z.string().trim().min(1, 'Please enter the business name').max(150),
  businessDescription: z.string().trim().max(500).optional().describe('Optional'),
  categoryIds: z.array(uuid).min(1, 'Please select at least one service category').max(50),
  areaIds: z.array(uuid).min(1, 'Please select at least one serviceable area').max(100),
  temporaryPassword: z.string().min(6).max(128).optional()
    .describe('The app generates one on the screen and shows it to the admin; if omitted the server generates one'),
});

export const RequestsQuery = z.object({
  status: z.enum(['pending', 'under_review', 'approved', 'rejected']).optional(),
  search: z.string().trim().max(100).optional(),
});
export const ServiceRequestsAdminQuery = z.object({
  status: z.enum(['pending', 'approved', 'rejected']).optional(),
  search: z.string().trim().max(100).optional().describe('Service name, vendor name or category'),
});

export const VendorsQuery = z.object({
  status: z.enum(['active', 'pending', 'under_review', 'approved', 'rejected', 'suspended']).optional()
    .describe('"active" = approved; "pending" also includes under_review'),
  search: z.string().trim().max(100).optional().describe('Business name, owner name or email'),
});

export const CategoryBody = z.object({
  name: z.string().trim().min(1).max(80),
  description: z.string().trim().max(500).optional(),
  icon: z.string().trim().max(60).optional().describe('Ionicons name, e.g. home-outline'),
  color: z.string().trim().max(20).optional(),
  sortOrder: z.number().int().optional(),
  isActive: z.boolean().optional(),
});

export const AreaBody = z.object({
  name: z.string().trim().min(1).max(120),
  city: z.string().trim().min(1).max(80),
  state: z.string().trim().min(1).max(80),
  pincode: z.string().trim().max(12).optional(),
  coordinates: z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) }).optional(),
  radius: z.number().positive().max(500).optional().describe('Service radius in miles'),
});

export const AdminServicesQuery = z.object({
  categoryId: uuid.optional(),
  vendorId: uuid.optional(),
  status: z.enum(['pending', 'approved', 'rejected', 'inactive']).optional(),
  search: z.string().trim().max(100).optional(),
});

export const BoysQuery = z.object({
  vendorId: uuid.optional(),
  status: z.enum(['active', 'inactive', 'suspended']).optional(),
  search: z.string().trim().max(100).optional(),
});
export const UsersQuery = z.object({
  status: z.enum(['active', 'inactive', 'suspended']).optional(),
  search: z.string().trim().max(100).optional(),
});
