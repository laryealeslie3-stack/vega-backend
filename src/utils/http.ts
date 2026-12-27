// Row -> app shape mappers. The app (React Native screens) uses nested `coordinates`, UI-specific status words, etc.
import { notFound } from './errors';

type Row = Record<string, any>;

export const must = <T>(row: T | null | undefined): T => {
  if (row == null) throw notFound();
  return row;
};

export const withCoordinates = (input: Row | null) => {
  const { latitude, longitude, ...rest } = must(input);
  return {
    ...rest,
    coordinates: latitude != null && longitude != null ? { lat: Number(latitude), lng: Number(longitude) } : undefined,
  };
};

// Service area as the screens use it: { id, name, city, state, pincode } (vendor-register shows it as zipCode)
export const toArea = (row: Row | null) => {
  const a: Row = withCoordinates(row);
  return { ...a, zipCode: a.pincode ?? null };
};

// Vendor-facing ServiceLocation (src/store/slices/vendorSlice.ts)
export const toLocation = (row: Row | null) => ({ ...withCoordinates(row), operatingHours: [] as unknown[] });

const flowKey = (slug?: string | null) => (slug && ['home', 'car', 'office'].includes(slug) ? slug : null);

// Vendor "Services" screen fields: name, category, price, duration, isActive, bookingsCount, rating
export const toService = (row: Row | null) => {
  const s = must(row);
  return { ...s, categoryKey: flowKey(s.categoryKey), category: s.categoryName, basePrice: s.price, bookingsCount: s.totalBookings, availability: [] as unknown[] };
};

// Categories: `key` = bookable flow (home | car | office) or null; `slug` = url-style name
const slugify = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
export const toCategory = (row: Row | null) => {
  const c = must(row);
  // a category may have a slug without a booking flow (e.g. car-washing): its services are sold at a fixed price
  return { ...c, key: flowKey(c.bookingKey), slug: slugify(String(c.name)) };
};

// Service request: the vendor screens also read areaCount / createdAt
export const toServiceRequest = (row: Row | null) => {
  const r = must(row);
  return { ...r, areaCount: (r.serviceableAreaIds ?? r.serviceableAreas ?? []).length, createdAt: r.submittedAt };
};

// Admin "Vendors" list shows approved vendors as "active"; the pending filter includes under_review
const uiVendorStatus = (s: string) => (s === 'approved' ? 'active' : s === 'under_review' ? 'pending' : s);

export const toAdminVendor = (row: Row | null) => {
  const v = must(row);
  return {
    id: v.id,
    name: v.ownerName,
    ownerName: v.ownerName,
    businessName: v.businessName,
    email: v.email,
    phone: v.phone,
    description: v.description,
    yearsInBusiness: v.yearsInBusiness,
    licenseNumber: v.registrationNumber,
    status: uiVendorStatus(v.status),
    approvalStatus: v.status,
    rejectionReason: v.rejectionReason,
    categories: v.categories,
    serviceAreas: v.serviceAreasList,
    services: v.totalServices,
    totalServiceBoys: v.totalServiceBoys,
    totalBookings: v.totalBookings,
    totalRevenue: v.totalRevenue,
    rating: v.rating,
    totalReviews: v.totalReviews,
    reviewedAt: v.reviewedAt,
    reviewCount: v.totalReviews,
    operatingHours: v.operatingHours ?? null,
    commissionRate: v.commissionRate ?? null,
    adminNotes: v.adminNotes ?? null,
    createdAt: v.createdAt,
  };
};

// Admin vendor-request screens (VendorListingRequest in src/types/vendorRequest.ts).
// Only fields the registration form collects are filled; the app's optional extras are simply absent.
export const toVendorRequest = (row: Row | null) => {
  const v = must(row);
  return {
    id: v.id,
    contactInfo: { ownerName: v.ownerName, email: v.email, phone: v.phone },
    businessInfo: {
      businessName: v.businessName,
      description: v.description,
      yearsInBusiness: v.yearsInBusiness,
      registrationNumber: v.registrationNumber ?? undefined,
      // the sign-up form has no address: show the first service area instead
      address: v.street ?? undefined,
      city: v.city ?? v.serviceAreasList?.[0]?.city ?? undefined,
      state: v.state ?? v.serviceAreasList?.[0]?.state ?? undefined,
      pincode: v.pincode ?? v.serviceAreasList?.[0]?.pincode ?? undefined,
    },
    categories: v.categories,
    serviceableAreas: v.serviceAreasList,
    requestedServices: [] as unknown[],
    status: v.status,
    submittedAt: v.createdAt,
    reviewedAt: v.reviewedAt ?? undefined,
    reviewedBy: v.reviewedByName ?? undefined,
    rejectionReason: v.rejectionReason ?? undefined,
    vendorId: v.status === 'approved' ? v.id : undefined,
  };
};

// Service boy: vendor screens say assignedJobs/completedJobs, admin screen says assignedOrders/completedOrders
export const toServiceBoy = (row: Row | null) => {
  const b = must(row);
  return { ...b, assignedOrders: b.assignedJobs, completedOrders: b.completedJobs };
};
