// Response shapes for bookings (Swagger only; they mirror the booking, jobs and vendor-bookings screens).
import { z } from 'zod';
import { uuid } from './common';
import { VendorPublicDto } from './entities';

const iso = z.string().describe('ISO 8601 timestamp');

export const BookingStatus = z.enum(['pending', 'confirmed', 'assigned', 'on_way', 'arrived', 'in_progress', 'completed', 'cancelled']);

export const QuoteLine = z.object({
  kind: z.enum(['base', 'surcharge', 'extra', 'fee', 'tax']),
  label: z.string(),
  amount: z.number().describe('USD'),
});

export const QuoteDto = z.object({
  category: z.enum(['home', 'car', 'office']),
  categoryId: uuid,
  categoryName: z.string(),
  currency: z.literal('USD'),
  serviceName: z.string(),
  serviceDetails: z.string(),
  servicePrice: z.number().describe('Price of the service before fee and tax'),
  platformFee: z.number(),
  tax: z.number(),
  total: z.number().describe('What the customer pays, rounded to whole dollars'),
  pricingVersion: z.number(),
  lines: z.array(QuoteLine),
});

export const VendorOfferDto = VendorPublicDto.extend({
  quote: QuoteDto.describe("This vendor's own price for the chosen options (its overrides applied)"),
  name: z.string().describe('= businessName'),
  price: z.number().describe('= quote.servicePrice (before fee and tax; the screen adds the fee and tax itself)'),
  discount: z.number().nullable().describe('Always null: there are no promotions yet'),
  badge: z.string().nullable().describe('Top Rated (best rating with reviews) or Budget Friendly (cheapest of several)'),
  estimatedArrival: z.string().nullable().describe('Always null for now: arrival times need vendor locations; the screen shows its default'),
  isAvailable: z.boolean(),
});

export const QuoteResponse = z.object({
  quote: QuoteDto.describe('Platform default price (reference)'),
  vendors: z.array(VendorOfferDto).describe('Approved, open vendors that offer every chosen option, cheapest first. The customer picks one; the vendor assigns the service boy.'),
});

export const PricingOption = z.object({
  key: z.string().describe('Value to send in `selections`'),
  label: z.string(),
  type: z.enum(['fixed', 'multiplier', 'surcharge']),
  value: z.number().describe('Price: base / surcharge in USD, or the multiplier'),
  requiresQuote: z.boolean(),
  description: z.string().nullable().describe('Shown under the option name'),
  included: z.array(z.string()).describe('Bullet list shown as "What is included"'),
  durationLabel: z.string().nullable().describe('e.g. "30-45 mins"'),
  examples: z.string().nullable().describe('e.g. example car models for a vehicle size'),
  enabled: z.boolean().optional().describe('Vendor view only: false = this vendor does not offer it'),
  platformValue: z.number().optional().describe('Vendor view only: the platform default price'),
  customized: z.boolean().optional().describe('Vendor view only: true when the vendor overrides something'),
  active: z.boolean().optional().describe('Admin view only: false = switched off for everyone'),
  sortOrder: z.number().optional().describe('Admin view only: display order'),
});
export const PricingDto = z.object({
  category: z.enum(['home', 'car', 'office']),
  categoryId: uuid,
  categoryName: z.string(),
  currency: z.literal('USD'),
  serviceBase: z.number(),
  platformFee: z.number(),
  taxRate: z.number(),
  pricingVersion: z.number(),
  fields: z.array(z.object({
    field: z.string().describe('Key inside `selections`'),
    kind: z.enum(['single', 'multiple']),
    required: z.boolean(),
    options: z.array(PricingOption),
  })),
});

export const SlotDto = z.object({
  slot: z.string().describe('Local time HH:mm'),
  startsAt: iso,
  available: z.boolean(),
});

export const BookingDto = z.object({
  id: uuid,
  bookingId: z.string().describe('Human readable id, e.g. VOP00000012'),
  code: z.string(),
  serviceName: z.string(),
  category: z.string().nullable(),
  categoryName: z.string().nullable().describe('= category (admin / web screens)'),
  serviceDetails: z.string().nullable(),
  customerId: uuid, customerName: z.string(), customerPhone: z.string().nullable(), customerEmail: z.string(),
  vendorId: uuid, vendorName: z.string(),
  serviceBoyId: uuid.optional(), serviceBoyName: z.string().optional(), serviceBoyPhone: z.string().optional(),
  status: BookingStatus,
  scheduledAt: iso,
  scheduledDate: z.string().describe('YYYY-MM-DD in the platform time zone'),
  scheduledTime: z.string().describe('h:mm AM/PM in the platform time zone'),
  address: z.string().nullable(),
  addressDetails: z.record(z.string(), z.unknown()),
  city: z.string().nullable().describe('= addressDetails.city'),
  coordinates: z.object({ lat: z.number(), lng: z.number() }).optional(),
  instructions: z.string().optional(),
  notes: z.string().optional().describe('= instructions'),
  selections: z.record(z.string(), z.unknown()),
  amount: z.number().describe('Total in USD'), totalAmount: z.number(), finalAmount: z.number().describe('= totalAmount'),
  priceBreakdown: z.object({ servicePrice: z.number(), platformFee: z.number(), tax: z.number(), total: z.number() }),
  paymentStatus: z.enum(['pending', 'paid', 'refunded']),
  cancelReason: z.string().optional(),
  cancelledBy: z.string().optional(),
  createdAt: iso,
  confirmedAt: iso.optional(), assignedAt: iso.optional(), startedAt: iso.optional(), completedAt: iso.optional(), cancelledAt: iso.optional(),
  rating: z.number().optional().describe('My rating (1-5) once reviewed'), review: z.string().optional().describe('My review text'),
});

export const ReviewDto = z.object({
  id: uuid, bookingId: uuid, bookingCode: z.string(), customerName: z.string().describe('First name and initial, e.g. "Cathy C."'),
  rating: z.number().describe('1-5'), comment: z.string().nullable(), review: z.string().nullable().describe('= comment'),
  serviceName: z.string().nullable(), createdAt: iso,
});
export const ReviewSummaryDto = z.object({
  averageRating: z.number(), totalReviews: z.number(),
  ratingBreakdown: z.object({ '5': z.number(), '4': z.number(), '3': z.number(), '2': z.number(), '1': z.number() }),
});
export const AdminDashboardDto = z.object({
  totalVendors: z.number(), pendingVendors: z.number(), activeVendors: z.number(), totalCustomers: z.number(), totalServiceBoys: z.number(),
  totalServices: z.number(), pendingServiceRequests: z.number(),
  totalBookings: z.number(), pendingBookings: z.number(), completedBookings: z.number(), todayBookings: z.number(), weekBookings: z.number(),
  totalRevenue: z.number().describe('USD, completed bookings'), todayRevenue: z.number(), weekRevenue: z.number().describe('Last 7 days'),
  monthlyRevenue: z.number().describe('This calendar month'),
  revenueGrowthWeek: z.number().nullable().describe('% change of the last 7 days against the 7 days before; null when there is nothing to compare'),
  bookingsGrowthWeek: z.number().nullable(),
});

export const BookingCountsDto = z.object({
  all: z.number(), pending: z.number(), confirmed: z.number(), assigned: z.number(), on_way: z.number(),
  arrived: z.number(), in_progress: z.number(), completed: z.number(), cancelled: z.number(),
});

export const AssignableBoyDto = z.object({
  id: uuid, name: z.string(), phone: z.string().nullable(), avatar: z.string().nullable(),
  isOnline: z.boolean(), rating: z.number(), availability: z.enum(['available', 'busy']),
  isBusy: z.boolean().describe('= availability is busy'),
});

export const JobStatus = z.enum(['assigned', 'accepted', 'on_way', 'arrived', 'in_progress', 'completed', 'cancelled']);
export const JobDto = z.object({
  id: uuid, bookingId: z.string(), serviceName: z.string(), category: z.string().nullable(), serviceDescription: z.string().nullable(),
  customerName: z.string(), customerPhone: z.string().nullable(), address: z.string().nullable(), city: z.string().nullable(), serviceAddress: z.string().nullable(),
  coordinates: z.object({ lat: z.number(), lng: z.number() }).optional(),
  scheduledAt: iso, scheduledDate: z.string(), scheduledTime: z.string(), instructions: z.string().optional(),
  status: JobStatus.describe('assigned = "New"; accepted after the service boy accepts'),
  amount: z.number(), distanceKm: z.number().nullable(), distance: z.string().nullable().describe('e.g. "2.5 km"; needs a recent location update'),
  acceptedAt: iso.optional(), startedAt: iso.optional(), completedAt: iso.optional(),
  createdAt: iso,
});
