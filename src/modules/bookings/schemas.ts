import { z } from 'zod';
import { PagingQuery, uuid } from '../../schemas/common';
import { BookingStatus } from '../../schemas/booking';

const option = z.string().trim().min(1).max(40);
const extras = z.array(option).max(20).default([]).describe('Extra service keys (see GET /pricing/{category})');

// What each booking flow collects (the option keys come from GET /pricing/{category})
const HomeSelections = z.object({
  cleaningType: option.describe('standard | deep | moveinout'),
  bedrooms: option.describe('studio | 1 | 2 | 3 | 4 | 5+'),
  bathrooms: option.describe('1 | 2 | 3 | 4 | 5+'),
  footage: option.describe('standard | large | verylarge | estate'),
  extras,
});
const CarSelections = z.object({
  carType: option.describe('sedan | suv | truck | van | luxury'),
  serviceType: option.describe('exterior | interior | full | premium'),
  extras,
});
const OfficeSelections = z.object({
  size: option.describe('small | medium | large (enterprise needs a custom quote)'),
  serviceType: option.describe('standard | deep | sanitization'),
  extras,
});

export const CategorySlug = z.enum(['home', 'car', 'office']);

export const QuoteBody = z.discriminatedUnion('category', [
  z.object({ category: z.literal('home'), selections: HomeSelections, areaId: uuid.optional() }),
  z.object({ category: z.literal('car'), selections: CarSelections, areaId: uuid.optional() }),
  z.object({ category: z.literal('office'), selections: OfficeSelections, areaId: uuid.optional() }),
]);

const Address = z.object({
  line: z.string().trim().min(1, 'Please enter the service address').max(300),
  city: z.string().trim().max(80).optional(),
  state: z.string().trim().max(80).optional(),
  pincode: z.string().trim().max(12).optional(),
  latitude: z.number().min(-90).max(90).optional(),
  longitude: z.number().min(-180).max(180).optional(),
});

const bookingFields = {
  vendorId: uuid.describe('Chosen from the vendors returned by POST /bookings/quote'),
  scheduledAt: z.iso.datetime({ offset: true }).describe('Start of one of the slots from GET /vendors/{id}/availability'),
  address: Address,
  instructions: z.string().trim().max(1000).optional().describe('Special instructions (optional)'),
};

export const CreateBookingBody = z.discriminatedUnion('category', [
  z.object({ category: z.literal('home'), selections: HomeSelections, ...bookingFields }),
  z.object({ category: z.literal('car'), selections: CarSelections, ...bookingFields }),
  z.object({ category: z.literal('office'), selections: OfficeSelections, ...bookingFields }),
]);

export const CategoryParams = z.object({ category: CategorySlug });
export const VendorIdParams = z.object({ id: uuid });
export const AvailabilityQuery = z.object({ date: z.iso.date().describe('YYYY-MM-DD, in the platform time zone') });
export const MyBookingsQuery = PagingQuery.extend({
  tab: z.enum(['upcoming', 'previous']).optional().describe('Upcoming = not completed/cancelled; Previous = completed/cancelled'),
});
export const BookingStatusQuery = PagingQuery.extend({
  status: BookingStatus.optional(),
  search: z.string().trim().max(100).optional(),
  vendorId: uuid.optional(),
});
