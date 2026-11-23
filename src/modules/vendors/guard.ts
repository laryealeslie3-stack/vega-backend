import type { FastifyRequest } from 'fastify';
import { one } from '../../db/pg';
import { authenticate, authorize } from '../../plugins/auth';
import { forbidden } from '../../utils/errors';

/** Loads the vendor profile of the logged-in vendor into req.vendorId */
export async function loadVendor(req: FastifyRequest) {
  const vendor = await one<{ id: string }>('fn_vendor_get_by_user', [req.auth!.id]);
  if (!vendor) throw forbidden('No vendor profile for this account');
  req.vendorId = vendor.id;
}

/** Everything in the vendor portal: logged in, role vendor, vendor profile loaded */
export const vendorGuard = [authenticate, authorize('vendor'), loadVendor];
