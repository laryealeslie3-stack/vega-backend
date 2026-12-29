import { z } from 'zod';
import { PagingQuery, uuid } from '../../schemas/common';
import { BookingStatus } from '../../schemas/booking';

// numbers are accepted too (the apps send bedroom / bathroom counts as numbers)
const option = z.union([z.string().trim().min(1).max(40), z.number()]);
const extras = z.array(option).max(20).default([]).describe('Extra service keys (see GET /pricing/{category})');

// What each booking flow collects (the option keys come from GET /pricing/{category})
const HomeSelections = z.object({
  cleaningType: option.describe('standard | deep | moveinout'),
  bedrooms: option.describe('studio | 1 | 2 | 3 | 4 | 5+'),
  bathrooms: option.describe('1 | 2 | 3 | 4 | 5+'),
  footage: option.describe('standard | large | verylarge | estate (custom = over 10,000 sq. ft. needs a quote)'),
  extras,
});
const CarSelections = z.object({
  carType: option.describe('compact | sedan | suv | large'),
  serviceType: option.describe('exterior | interior | full | detailing'),
  extras,
});
const OfficeSelections = z.object({
  size: option.describe('small | medium | large (enterprise needs a custom quote)'),
  serviceType: option.describe('standard | deep | disinfection | moveinout'),
  restrooms: z.number().int().min(1).max(20).optional().describe('Number of restrooms; the first 2 are included, each extra one adds a surcharge'),
  extras,
});

export const CategorySlug = z.enum(['home', 'car', 'office']);

const serviceId = uuid.optional().describe('Book this vendor service (GET /services): its own name and prices, and only its vendor');
// A service in a category without a booking flow: fixed price, nothing to choose
const FixedService = { category: z.literal('service'), serviceId: uuid, selections: z.object({}).default({}) };

const LatLng = z.object({ latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180) });
// City and state of the service address. With the location they decide the sales tax, so send the same with the quote, the coupon and the booking.
const cityFields = {
  city: z.string().trim().max(80).optional().describe('City of the service address: decides the sales tax'),
  state: z.string().trim().max(80).optional().describe('Its state, e.g. TX or Texas'),
};
const quoteFields = {
  areaId: uuid.optional(),
  location: LatLng.optional().describe('Where the service is wanted: only vendors with a live service there are returned, each with its own best-priced one (`serviceId`)'),
  ...cityFields,
  scheduledAt: z.iso.datetime({ offset: true }).optional().describe('Chosen slot: vendors that are busy then have `isAvailable: false`'),
};

export const QuoteBody = z.discriminatedUnion('category', [
  z.object({ category: z.literal('home'), selections: HomeSelections, ...quoteFields, serviceId }),
  z.object({ category: z.literal('car'), selections: CarSelections, ...quoteFields, serviceId }),
  z.object({ category: z.literal('office'), selections: OfficeSelections, ...quoteFields, serviceId }),
  z.object({ ...FixedService, ...quoteFields }),
]);

const Address = z.object({
  line: z.string().trim().min(1, 'Please enter the service address').max(300),
  city: z.string().trim().max(80).optional(),
  state: z.string().trim().max(80).optional(),
  pincode: z.string().trim().max(12).optional(),
  latitude: z.number().min(-90).max(90).optional(),
  longitude: z.number().min(-180).max(180).optional(),
});

const couponCode = z.string().trim().min(1, 'Please enter a coupon code').max(40);
const bookingFields = {
  couponCode: couponCode.optional().describe('Checked again when booking'),
  paymentMethod: z.enum(['card', 'after_service']).default('after_service').describe('card: pay now with `POST /bookings/{id}/pay`; the vendor gets the booking once it is paid'),
  vendorId: uuid.describe('Chosen from the vendors returned by POST /bookings/quote'),
  scheduledAt: z.iso.datetime({ offset: true }).describe('Start of one of the slots from GET /vendors/{id}/availability'),
  address: Address,
  location: LatLng.optional().describe('The `location` of the quote; used for the sales tax when the position of the address is not known'),
  total: z.number().min(0).optional().describe('The total the customer saw. 409 when the price is another one by now.'),
  instructions: z.string().trim().max(1000).optional().describe('Special instructions (optional)'),
};

export const CreateBookingBody = z.discriminatedUnion('category', [
  z.object({ category: z.literal('home'), selections: HomeSelections, serviceId, ...bookingFields }),
  z.object({ category: z.literal('car'), selections: CarSelections, serviceId, ...bookingFields }),
  z.object({ category: z.literal('office'), selections: OfficeSelections, serviceId, ...bookingFields }),
  z.object({ ...FixedService, ...bookingFields }),
]);

const couponFields = { couponCode, vendorId: uuid, location: LatLng.optional().describe('As in the quote'), ...cityFields };
export const ApplyCouponBody = z.discriminatedUnion('category', [
  z.object({ category: z.literal('home'), selections: HomeSelections, serviceId, ...couponFields }),
  z.object({ category: z.literal('car'), selections: CarSelections, serviceId, ...couponFields }),
  z.object({ category: z.literal('office'), selections: OfficeSelections, serviceId, ...couponFields }),
  z.object({ ...FixedService, ...couponFields }),
]);

export const CategoryParams = z.object({ category: CategorySlug });
export const VendorIdParams = z.object({ id: uuid });
export const AvailabilityQuery = z.object({ date: z.iso.date().describe('YYYY-MM-DD, in the platform time zone') });
export const SlotsQuery = z.object({
  date: z.iso.date().describe('YYYY-MM-DD, in the platform time zone'),
  serviceId: uuid.optional().describe('Slots of the vendor of this service'),
  category: CategorySlug.optional().describe('Slots in which any vendor offering the category at the location is free'),
  latitude: z.coerce.number().min(-90).max(90).optional(),
  longitude: z.coerce.number().min(-180).max(180).optional(),
}).refine((q) => q.serviceId || (q.category && q.latitude !== undefined && q.longitude !== undefined), 'Send serviceId, or category with latitude and longitude');
export const MyBookingsQuery = PagingQuery.extend({
  tab: z.enum(['upcoming', 'previous']).optional().describe('Upcoming = not completed/cancelled; Previous = completed/cancelled'),
});
export const CancelBody = z.object({ reason: z.string().trim().max(500).optional() }).nullish();
export const RescheduleBody = z.object({ scheduledAt: z.iso.datetime({ offset: true }).describe('The `startsAt` of a slot from GET /vendors/{id}/availability') });
export const ReviewBody = z.object({
  rating: z.number().int().min(1, 'Please choose a rating').max(5),
  comment: z.string().trim().max(1000).optional(),
  review: z.string().trim().max(1000).optional().describe('Alias of comment'),
});
export const ReviewsQuery = PagingQuery.extend({ sort: z.enum(['recent', 'highest', 'lowest']).optional() });
const STATUS_TOKENS: string[] = [...BookingStatus.options, 'active'];
/** `confirmed`, a comma list (`confirmed,assigned`) or the group `active` (confirmed, assigned, on_way, arrived, in_progress) */
export const StatusFilter = z.string().trim().max(120)
  .refine((v) => v.split(',').every((t) => STATUS_TOKENS.includes(t.trim())), 'Unknown booking status')
  .transform((v) => v.split(',').map((t) => t.trim()).join(','))
  .describe('One status, a comma list (confirmed,assigned) or the group `active` (confirmed, assigned, on_way, arrived, in_progress)');
export const BookingStatusQuery = PagingQuery.extend({
  status: StatusFilter.optional(),
  search: z.string().trim().max(100).optional(),
  vendorId: uuid.optional(),
});
