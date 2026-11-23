import { one } from '../../db/pg';
import { strictLimit } from '../../plugins/security';
import { errors } from '../../schemas/common';
import { VendorAppliedDto } from '../../schemas/entities';
import type { AppPlugin } from '../../types/app';
import { hashPassword } from '../../utils/crypto';
import { VendorApplyBody } from './schemas';

/** Public: vendor self-registration (auth/vendor-register.tsx) */
export const vendorPublicRoutes: AppPlugin = async (app) => {
  app.post('/vendor/register', {
    config: { rateLimit: strictLimit(5) },
    schema: {
      tags: ['Vendor'],
      summary: 'Submit a vendor application',
      description:
        'The 4-step "Become a Vendor" form: personal info, business details, categories, areas. ' +
        'Get the category and area IDs from the public `GET /categories` and `GET /areas`. ' +
        'The application is `pending`; the vendor cannot log in until an admin approves it ' +
        '(login returns 403 `VENDOR_PENDING` meanwhile). No session is returned — the app sends them to the login screen.',
      body: VendorApplyBody,
      response: { 201: VendorAppliedDto, ...errors(400, 409, 429) },
    },
  }, async (req, reply) => {
    const b = req.body;
    const common = [
      b.email, await hashPassword(b.password), b.ownerName, b.phone,
      b.businessName, b.businessDescription, b.yearsInBusiness == null ? null : Number(b.yearsInBusiness),
      b.licenseNumber || null, b.categoryIds,
    ];
    const created = b.areaIds?.length
      ? await one<{ userId: string; vendorId: string }>('fn_vendor_apply', [...common, b.areaIds])
      : await one<{ userId: string; vendorId: string }>('fn_vendor_apply_with_area', [
          ...common, b.serviceArea!.name, b.serviceArea!.city, b.serviceArea!.state, b.serviceArea!.pincode ?? null,
          b.serviceArea!.coordinates?.lat ?? null, b.serviceArea!.coordinates?.lng ?? null, b.serviceArea!.radius ?? null,
        ]);
    return reply.code(201).send({
      message: 'Application submitted. Our team will review it and get back to you within 2-3 business days.',
      vendorId: created!.vendorId,
      status: 'pending',
    });
  });
};
