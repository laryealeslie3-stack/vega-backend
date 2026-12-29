import { rows } from '../../db/pg';

type Row = Record<string, any>;

/** The street with city, state and postal code, so whoever goes there can find it; nothing is said twice */
function fullAddress(a: { city?: string; state?: string; pincode?: string } | null, line: string | null): string | null {
  if (!line) return null;
  // whole words: "NY" is not in "Albany"
  const words = (text: string) => ` ${text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `;
  const missing = (text?: string) => (text && !words(line).includes(words(text)) ? text : undefined);
  return [line, missing(a?.city), [missing(a?.state), missing(a?.pincode)].filter(Boolean).join(' ')].filter(Boolean).join(', ');
}

export interface Settings {
  /** Sales tax of the cities without a rate of their own */
  taxRate: number;
  timezone: string;
  /** Percent of the service price, for vendors without a rate of their own */
  commissionPct: number;
}

export async function getSettings(): Promise<Settings> {
  const list = await rows<{ key: string; value: unknown }>('fn_platform_settings');
  const m = Object.fromEntries(list.map((r) => [r.key, r.value]));
  return { taxRate: Number(m.tax_rate ?? 0.08), timezone: String(m.timezone ?? 'UTC'), commissionPct: Number(m.commission_pct ?? 15) };
}

const dateOf = (iso: Date | string, tz: string) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso));
const timeOf = (iso: Date | string, tz: string) =>
  new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', minute: '2-digit', hour12: true }).format(new Date(iso));

// the screens say "pending" for unpaid
const PAYMENT: Record<string, string> = { unpaid: 'pending', paid: 'paid', refunded: 'refunded', partially_refunded: 'refunded', failed: 'pending' };

/** Booking as the customer, vendor and admin screens use it. */
export function toBooking(row: Row, tz: string) {
  return {
    id: row.id,
    bookingId: row.code,
    code: row.code,
    serviceId: row.serviceId ?? undefined,
    serviceName: row.serviceName,
    category: row.categoryName,
    categoryName: row.categoryName,
    serviceDetails: row.serviceDetails,
    customerId: row.userId,
    customerName: row.customerName,
    customerPhone: row.customerPhone,
    customerEmail: row.customerEmail?.endsWith('@deleted.invalid') ? null : row.customerEmail, // the account was deleted
    vendorId: row.vendorId,
    vendorName: row.vendorName,
    serviceBoyId: row.serviceBoyId ?? undefined,
    serviceBoyName: row.serviceBoyName ?? undefined,
    serviceBoyPhone: row.serviceBoyPhone ?? undefined,
    status: row.status,
    scheduledAt: row.scheduledAt,
    scheduledDate: dateOf(row.scheduledAt, tz),
    scheduledTime: timeOf(row.scheduledAt, tz),
    address: fullAddress(row.address, row.addressLine),
    addressDetails: row.address,
    city: row.address?.city ?? null,
    coordinates: row.latitude != null && row.longitude != null ? { lat: Number(row.latitude), lng: Number(row.longitude) } : undefined,
    instructions: row.instructions ?? undefined,
    notes: row.instructions ?? undefined,
    selections: row.selections,
    amount: row.total,
    totalAmount: row.total,
    finalAmount: row.total,
    priceBreakdown: { servicePrice: row.subtotal, discount: row.discount, platformFee: row.platformFee, taxRate: row.taxRate, tax: row.tax, total: row.total },
    paymentStatus: PAYMENT[row.paymentStatus] ?? 'pending',
    paymentMethod: row.paymentMethod as 'card' | 'after_service',
    couponCode: row.couponCode ?? undefined,
    paidWith: (row.paidWith ?? undefined) as 'card' | 'cash' | undefined,
    cancelReason: row.cancelReason ?? undefined,
    cancelledBy: row.cancelledByRole ?? undefined,
    createdAt: row.createdAt,
    confirmedAt: row.confirmedAt ?? undefined,
    assignedAt: row.assignedAt ?? undefined,
    startedAt: row.startedAt ?? undefined,
    completedAt: row.completedAt ?? undefined,
    cancelledAt: row.cancelledAt ?? undefined,
    rating: row.rating ?? undefined,
    review: row.review ?? undefined,
  };
}

const km = (lat1: number, lon1: number, lat2: number, lon2: number) => {
  const r = (d: number) => (d * Math.PI) / 180;
  const a = Math.sin(r(lat2 - lat1) / 2) ** 2 + Math.cos(r(lat1)) * Math.cos(r(lat2)) * Math.sin(r(lon2 - lon1) / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.sqrt(a));
};

/** Booking as the service-boy Jobs screen uses it (status = job status: assigned | accepted | on_way | ...). */
export function toJob(row: Row, tz: string) {
  const b = toBooking(row, tz);
  let distanceKm: number | null = null;
  if (row.serviceBoyLatitude != null && row.serviceBoyLongitude != null && row.latitude != null && row.longitude != null) {
    distanceKm = Math.round(km(Number(row.serviceBoyLatitude), Number(row.serviceBoyLongitude), Number(row.latitude), Number(row.longitude)) * 10) / 10;
  }
  return {
    id: b.id,
    bookingId: b.code,
    serviceName: b.serviceName,
    category: b.categoryName,
    serviceDescription: b.serviceDetails,
    customerName: b.customerName,
    customerPhone: b.customerPhone,
    address: b.address,
    city: b.city,
    serviceAddress: b.address,
    coordinates: b.coordinates,
    scheduledAt: b.scheduledAt,
    scheduledDate: b.scheduledDate,
    scheduledTime: b.scheduledTime,
    instructions: b.instructions,
    status: row.jobStatus,
    amount: b.priceBreakdown.servicePrice,
    paymentStatus: b.paymentStatus,
    paidWith: b.paidWith,
    amountToCollect: b.paymentStatus === 'pending' && b.status !== 'cancelled' ? b.totalAmount : 0,
    tax: b.priceBreakdown.tax,
    distanceKm,
    // the app is used in the USA
    distance: distanceKm == null ? null : `${Math.max(0.1, Math.round((distanceKm / 1.609344) * 10) / 10)} mi`,
    acceptedAt: row.serviceBoyAcceptedAt ?? undefined,
    startedAt: b.startedAt,
    completedAt: b.completedAt,
    createdAt: b.createdAt,
  };
}
