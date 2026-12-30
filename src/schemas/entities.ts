// Response shapes (used for Swagger documentation; they mirror the app's Redux types and screens).
import { z } from 'zod';
import { uuid } from './common';

const iso = z.string().describe('ISO 8601 timestamp');
const nstr = z.string().nullable();

export const Role = z.enum(['user', 'vendor', 'serviceBoy', 'admin']);

/** What the person chose in the settings of the app. Missing = on. */
export const PreferencesDto = z.object({
  push: z.boolean().optional(),
  sms: z.boolean().optional(),
  email: z.boolean().optional(),
  language: z.string().optional(),
});

export const UserDto = z.object({
  id: uuid,
  email: z.string(),
  name: z.string(),
  phone: z.string(),
  role: Role,
  avatar: z.string().optional(),
  mustChangePassword: z.boolean(),
  preferences: PreferencesDto,
});

export const SessionDto = z.object({
  user: UserDto,
  token: z.string().describe('JWT access token (short lived, send as Authorization: Bearer ...)'),
  refreshToken: z.string().describe('Opaque rotating refresh token; exchange at POST /auth/refresh'),
});

export const CategoryDto = z.object({
  id: uuid, name: z.string(), description: nstr, icon: nstr, color: nstr,
  sortOrder: z.number(), isActive: z.boolean(), servicesCount: z.number(), createdAt: iso,
  key: z.enum(['home', 'car', 'office']).nullable().describe('Bookable flow (the `category` of POST /bookings/quote); null = not bookable online'),
  slug: z.string().describe('URL-style name, e.g. home-cleaning'),
});

export const AreaDto = z.object({
  id: uuid, name: z.string(), city: z.string(), state: z.string(), pincode: nstr,
  zipCode: nstr.describe('Same as pincode (the vendor sign-up screen calls it zipCode)'),
  coordinates: z.object({ lat: z.number(), lng: z.number() }).optional(),
  radius: z.number().nullable(), isActive: z.boolean(), vendorsCount: z.number(), createdAt: iso,
  taxRate: z.number().describe('Sales tax customers pay in its city, 0.0825 = 8.25%'),
  taxIsDefault: z.boolean().describe('true = the city has no rate of its own'),
});

export const LocationDto = z.object({
  id: uuid.describe('Area ID'), vendorId: uuid, name: z.string(), city: z.string(), state: z.string(), pincode: nstr,
  address: z.string(), coordinates: z.object({ lat: z.number(), lng: z.number() }).optional(),
  serviceRadius: z.number().nullable(), operatingHours: z.array(z.unknown()), isActive: z.boolean(), createdAt: iso,
  areaIsActive: z.boolean().describe('false: Vega switched the area off, so customers there find no services'),
});

export const ServiceStatus = z.enum(['pending', 'approved', 'rejected', 'inactive']);
export const ServiceDto = z.object({
  id: uuid, vendorId: uuid, vendorName: z.string(), vendorLogo: nstr, vendorRating: z.number(),
  categoryId: uuid, categoryName: z.string(), category: z.string().optional().describe('= categoryName (vendor Services screen)'),
  name: z.string(), description: nstr,
  price: z.number().describe('USD'), basePrice: z.number().optional().describe('= price (vendor Services screen)'),
  duration: z.number().describe('minutes'), images: z.array(z.string()),
  status: ServiceStatus, isActive: z.boolean(), rejectionReason: nstr,
  totalBookings: z.number(), bookingsCount: z.number().optional().describe('= totalBookings'),
  rating: z.number(), totalReviews: z.number(),
  areaIds: z.array(uuid), createdAt: iso,
  categoryKey: z.string().nullable().optional().describe('Booking flow of the category (home | car | office); null = fixed price, no options'),
  startingPrice: z.number().optional().describe('Customer catalogue: the lowest price of the service for any choice of options (before tax)'),
  vendorIsOpen: z.boolean().optional().describe('false = the vendor is not accepting bookings right now'),
});

// ---- Vendors ----
const CategoryRef = z.object({ id: uuid, name: z.string(), icon: nstr });
const AreaRef = z.object({ id: uuid, name: z.string(), city: z.string(), state: z.string(), pincode: nstr, zipCode: nstr });

export const VendorDto = z.object({
  id: uuid,
  name: z.string().describe('Owner name (the admin Vendors list calls it name)'),
  ownerName: z.string(),
  businessName: z.string(),
  email: z.string(),
  phone: nstr,
  description: nstr,
  yearsInBusiness: z.number().nullable(),
  licenseNumber: nstr,
  status: z.enum(['active', 'pending', 'rejected', 'suspended']).describe('UI status: approved is shown as "active", under_review as "pending"'),
  approvalStatus: z.enum(['pending', 'under_review', 'approved', 'rejected', 'suspended']).describe('Raw status'),
  rejectionReason: nstr,
  categories: z.array(CategoryRef),
  serviceAreas: z.array(AreaRef),
  services: z.number().describe('Number of services'),
  totalServiceBoys: z.number(), totalBookings: z.number(), totalRevenue: z.number(),
  rating: z.number(), totalReviews: z.number(),
  reviewedAt: nstr,
  reviewCount: z.number().describe('= totalReviews (vendor profile screen)'),
  operatingHours: nstr.describe('Free text, e.g. "8 AM - 8 PM"'),
  commissionRate: z.number().nullable().describe('Percent set at approval; null = platform default. In `/vendor/profile` always the rate that counts'),
  adminNotes: nstr,
  createdAt: iso,
});
export const VendorDetailDto = VendorDto;

/** admin vendor-request screens (VendorListingRequest) */
export const VendorRequestDto = z.object({
  id: uuid,
  contactInfo: z.object({ ownerName: z.string(), email: z.string(), phone: nstr }),
  businessInfo: z.object({
    businessName: z.string(), description: nstr, yearsInBusiness: z.number().nullable(),
    registrationNumber: z.string().optional().describe('The licence / registration number, if the vendor entered one'),
    address: z.string().optional(), city: z.string().optional(), state: z.string().optional(), pincode: z.string().optional(),
  }),
  categories: z.array(CategoryRef),
  serviceableAreas: z.array(AreaRef),
  requestedServices: z.array(z.unknown()).describe('Always empty: the sign-up form does not collect services'),
  status: z.enum(['pending', 'under_review', 'approved', 'rejected', 'suspended']),
  submittedAt: iso, reviewedAt: z.string().optional(), reviewedBy: z.string().optional(),
  rejectionReason: z.string().optional(), vendorId: uuid.optional(),
});

export const VendorAppliedDto = z.object({
  message: z.string(),
  vendorId: uuid,
  status: z.literal('pending'),
});
export const AdminVendorCreatedDto = z.object({
  vendor: VendorDto,
  credentials: z.object({
    email: z.string(),
    temporaryPassword: z.string().describe('Shown once to the admin; the vendor must change it on first login'),
  }),
});

export const VendorPublicDto = z.object({
  id: uuid, businessName: z.string(), logo: nstr, rating: z.number(), totalReviews: z.number(),
  totalBookings: z.number(), servicesCount: z.number(), isVerified: z.boolean(), joinedAt: iso,
  description: nstr, serviceNames: z.array(z.string()).describe('Names of the vendor\'s approved services'),
  isOpen: z.boolean().describe('Store open / closed'), isStoreOpen: z.boolean().optional().describe('= isOpen'),
});

export const VendorDetailPublicDto = VendorPublicDto.extend({
  phone: nstr,
  categories: z.array(z.object({ id: uuid, name: z.string(), icon: nstr })),
  serviceAreas: z.array(z.object({ id: uuid, name: z.string(), city: z.string(), state: z.string() })),
  services: z.array(z.object({
    id: uuid, name: z.string(), price: z.number(), duration: z.number().describe('minutes'), categoryName: z.string(),
    startingPrice: z.number().describe('Lowest price a customer can get, before tax'),
  })),
});

// ---- Service requests (vendor "Add New Service" -> admin approval) ----
export const ServiceRequestDto = z.object({
  id: uuid, vendorId: uuid, vendorName: z.string(),
  categoryId: uuid, categoryName: z.string(), serviceName: z.string(), description: nstr,
  price: z.number().describe('USD'), duration: z.number().describe('minutes'),
  serviceableAreaIds: z.array(uuid),
  serviceableAreas: z.array(z.object({ id: uuid, name: z.string(), city: z.string(), state: z.string() })),
  status: z.enum(['pending', 'approved', 'rejected']),
  submittedAt: iso, reviewedAt: nstr, reviewedBy: nstr, rejectionReason: nstr, notes: nstr,
  serviceId: uuid.nullable().describe('The live service created on approval'),
  pricingOverrides: z.record(z.string(), z.object({ value: z.number().optional(), enabled: z.boolean().optional() })).optional().describe("The vendor's own option prices, by rule key (e.g. cleaning_type.deep)"),
  areaCount: z.number().describe('Number of serviceable areas'),
  createdAt: iso.describe('= submittedAt'),
});

export const ServiceBoyDto = z.object({
  id: uuid, userId: uuid, vendorId: uuid, vendorName: z.string(), name: z.string(), email: z.string(), phone: nstr,
  avatar: nstr, status: z.enum(['active', 'inactive', 'suspended']), isOnline: z.boolean(), rating: z.number(),
  totalReviews: z.number(), completedJobs: z.number(), assignedJobs: z.number(),
  activeJobsCount: z.number().optional().describe('Jobs not finished yet (assigned, on_way, arrived, in_progress)'),
  completedJobsCount: z.number().optional().describe('= completedJobs'),
  completedOrders: z.number().optional().describe('= completedJobs (admin screen)'),
  assignedOrders: z.number().optional().describe('= assignedJobs (admin screen)'),
  serviceArea: nstr.optional(), workingHours: nstr.optional(),
  createdAt: iso, joinedAt: iso,
});
export const ServiceBoyCreatedDto = ServiceBoyDto.extend({
  temporaryPassword: z.string().optional().describe('Outside production, and when the email with it could not be sent'),
});

export const AdminUserDto = z.object({
  id: uuid, name: z.string(), email: z.string(), phone: nstr, avatar: nstr,
  status: z.enum(['active', 'inactive', 'suspended']), totalBookings: z.number(), joinedAt: iso,
});
