import { z } from 'zod';
import { strictLimit } from '../../plugins/security';
import { errors } from '../../schemas/common';
import type { AppPlugin } from '../../types/app';
import { findPosition, searchAddresses } from '../../utils/address-search';

const AddressDto = z.object({
  line: z.string().describe('For the address field, e.g. "350 5th Avenue"'),
  area: z.string().describe('City, state and postal code, to show under it'),
  city: z.string().nullable(), state: z.string().nullable(), pincode: z.string().nullable(),
  latitude: z.number(), longitude: z.number(),
});

/** Open to guests: they choose the address before they log in */
export const placeRoutes: AppPlugin = async (app) => {
  app.get('/places/search', {
    config: { rateLimit: strictLimit(60) },
    schema: {
      tags: ['Places'],
      summary: 'Address suggestions while typing',
      description: 'Up to 5, nearest first when latitude and longitude are sent. `available: false` = the address service does not answer; let the customer type the address.',
      querystring: z.object({
        q: z.string().trim().min(3).max(150),
        latitude: z.coerce.number().min(-90).max(90).optional(),
        longitude: z.coerce.number().min(-180).max(180).optional(),
      }),
      response: { 200: z.object({ available: z.boolean(), addresses: z.array(AddressDto) }), ...errors(400) },
    },
  }, async (req) => {
    const { q, latitude, longitude } = req.query;
    const addresses = await searchAddresses(q, latitude !== undefined && longitude !== undefined ? { latitude, longitude } : undefined);
    return { available: addresses !== null, addresses: addresses ?? [] };
  });

  app.get('/places/position', {
    config: { rateLimit: strictLimit(60) },
    schema: {
      tags: ['Places'],
      summary: 'Position of a typed place',
      description: 'For a service area, a city or an address the phone itself cannot find. `position` is null when it is not found.',
      querystring: z.object({ q: z.string().trim().min(3).max(250) }),
      response: { 200: z.object({ position: z.object({ latitude: z.number(), longitude: z.number() }).nullable() }), ...errors(400) },
    },
  }, async (req) => ({ position: await findPosition(req.query.q) }));
};
