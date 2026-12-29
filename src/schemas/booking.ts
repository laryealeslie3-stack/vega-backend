// Response shapes for bookings (Swagger only; they mirror the booking, jobs and vendor-bookings screens).
import { z } from 'zod';
import { uuid } from './common';
import { VendorPublicDto } from './entities';

const iso = z.string().describe('ISO 8601 timestamp');

export const BookingStatus = z.enum(['payment_pending', 'pending', 'confirmed', 'assigned', 'on_way', 'arrived', 'in_progress', 'completed', 'cancelled'])
  .describe('payment_pending = waiting for the card payment; only the customer sees it');

export const QuoteLine = z.object({
  kind: z.enum(['base', 'surcharge', 'extra', 'discount', 'tax']),
  label: z.string(),
  amount: z.number().describe('USD; negative for a discount'),
});

export const QuoteDto = z.object({
  category: z.enum(['home', 'car', 'office', 'service']).describe('`service` = a vendor service with a fixed price and no options'),
  categoryId: uuid,
  categoryName: z.string(),
  currency: z.literal('USD'),
  serviceName: z.string(),
  serviceDetails: z.string(),
  servicePrice: z.number().describe('Price of the service before tax'),
  discount: z.number().describe('Taken off by a coupon, before tax'),
  couponCode: z.string().optional(),
  taxRate: z.number().describe('Sales tax at the address, 0.0825 = 8.25%. An estimate while the place is not known'),
  tax: z.number(),
  total: z.number().describe('What the customer pays, exact to the cent'),
  pricingVersion: z.number(),
  lines: z.array(QuoteLine),
});

export const VendorOfferDto = VendorPublicDto.extend({
  quote: QuoteDto.describe("This vendor's own price for the chosen options (its overrides applied)"),
  name: z.string().describe('= businessName'),
  price: z.number().describe('= quote.servicePrice (before tax)'),
  discount: z.number().nullable().describe('Always null: discounts come from coupons, see `POST /bookings/coupon`'),
  badge: z.string().nullable().describe('Top Rated (best rating with reviews) or Budget Friendly (cheapest of several)'),
  estimatedArrival: z.string().nullable().describe('Always null for now: arrival times need vendor locations; the screen shows its default'),
  isAvailable: z.boolean().describe('false = busy at the requested `scheduledAt`'),
  serviceId: uuid.optional().describe('The vendor service behind this price: send it when booking'),
  serviceName: z.string().optional(),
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
  pricingVersion: z.number(),
  fields: z.array(z.object({
    field: z.string().describe('Key inside `selections`'),
    kind: z.enum(['single', 'multiple', 'count']),
    required: z.boolean(),
    min: z.number().optional().describe('count fields (office restrooms)'),
    max: z.number().optional().describe('count fields'),
    includedCount: z.number().optional().describe('count fields: how many the price includes'),
    extraPrice: z.number().optional().describe('count fields: USD for each one above includedCount'),
    options: z.array(PricingOption),
  })),
});

const NextSlotDto = z.object({ date: z.string().describe('YYYY-MM-DD'), slot: z.string(), startsAt: iso });
export const SlotsDto = z.object({
  slots: z.array(z.object({ slot: z.string().describe('Local time HH:mm'), startsAt: iso, available: z.boolean() })),
  nextAvailable: z.array(NextSlotDto).describe('When the day has no free slot: the next free ones within two weeks'),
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
  serviceId: uuid.optional().describe('The vendor service that was booked; absent for a booking made from the category flow'),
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
  priceBreakdown: z.object({
    servicePrice: z.number(), discount: z.number(),
    platformFee: z.number().describe('0. Only bookings made while there was a platform fee have one'),
    taxRate: z.number().nullable().describe('Sales tax at the address, 0.0825 = 8.25%; null for older bookings'),
    tax: z.number(), total: z.number(),
  }),
  couponCode: z.string().optional().describe('Vega pays for the discount; it does not lower what the vendor earns'),
  paymentStatus: z.enum(['pending', 'paid', 'refunded']).describe('A cancelled booking that is still `paid` is being refunded'),
  paymentMethod: z.enum(['card', 'after_service']).describe('What the customer chose when booking'),
  paidWith: z.enum(['card', 'cash']).optional(),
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
  amount: z.number().describe('Service price, without tax'), paymentStatus: z.enum(['pending', 'paid', 'refunded']), paidWith: z.enum(['card', 'cash']).optional(),
  amountToCollect: z.number().describe('What the customer still has to pay in total, with tax; 0 when paid'),
  tax: z.number().describe('The sales tax in the total'),
  distanceKm: z.number().nullable(), distance: z.string().nullable().describe('e.g. "1.6 mi"; needs a recent location update'),
  acceptedAt: iso.optional(), startedAt: iso.optional(), completedAt: iso.optional(),
  createdAt: iso,
});

// ============================================
// BOOKING FLOW STEPS (Dynamic step configuration)
// ============================================
export const FlowStepType = z.enum(['single-select', 'multi-field', 'multi-select', 'count']);

export const FlowStepDto = z.object({
  stepOrder: z.number().describe('1-based step number within the configuration steps'),
  stepKey: z.string().describe('Unique key for routing: cleaning-type, home-size, extras'),
  title: z.string().describe('Display title: Cleaning Type, Home Size'),
  subtitle: z.string().nullable().describe('Optional subtitle'),
  stepType: FlowStepType.describe('single-select: one option, multi-field: multiple fields on one screen, multi-select: extras'),
  fields: z.array(z.string()).describe('Pricing field names from GET /pricing/{category}'),
  isRequired: z.boolean(),
  icon: z.string().nullable().describe('Ionicons icon name'),
});

export const FlowConfigDto = z.object({
  category: z.enum(['home', 'car', 'office']),
  categoryId: uuid,
  categoryName: z.string(),
  configSteps: z.number().describe('Number of configuration steps (before choose-cleaner)'),
  totalSteps: z.number().describe('Total steps including choose-cleaner, schedule, confirmation'),
  steps: z.array(FlowStepDto).describe('Configuration steps in order'),
});

export const FlowStepAdminDto = FlowStepDto.extend({
  id: uuid,
  categoryId: uuid,
  categorySlug: z.string(),
  isActive: z.boolean(),
  createdAt: iso,
  updatedAt: iso,
});
