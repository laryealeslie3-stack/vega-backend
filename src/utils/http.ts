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

// Vendor "Services" screen fields: name, category, price, duration, isActive, bookingsCount, rating
export const toService = (row: Row | null) => {
  const s = must(row);
  return { ...s, category: s.categoryName, bookingsCount: s.totalBookings, availability: [] as unknown[] };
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
