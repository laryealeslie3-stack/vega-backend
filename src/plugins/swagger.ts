import type { FastifyInstance } from 'fastify';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import { jsonSchemaTransform } from 'fastify-type-provider-zod';
import { env } from '../config/env';

export const API_TAGS = [
  { name: 'Auth', description: 'Register, login (email + Google), token refresh, password reset' },
  { name: 'Me', description: 'Current user profile, preferences and push tokens' },
  { name: 'Catalog', description: 'Public browsing for customers: categories, areas, services, vendors' },
  { name: 'Customer', description: 'Customer extras: saved location, saved addresses, enterprise office quote requests' },
  { name: 'Bookings', description: 'Customer booking flow: prices, slots, quote, place and view bookings' },
  { name: 'Vendor: Pricing', description: 'Per-vendor prices, descriptions and included lists that override the platform defaults' },
  { name: 'Vendor: Bookings', description: 'Vendor Bookings screen: list, accept, reject, assign service boy' },
  { name: 'Vendor', description: 'Vendor registration and the vendor portal (profile, locations, services, service boys)' },
  { name: 'Service Boy', description: 'Service-boy portal: profile, online switch, location, jobs' },
  { name: 'Admin: Vendors', description: 'Review, approve, reject, suspend vendors' },
  { name: 'Admin: Catalog', description: 'Categories, service areas and service approvals' },
  { name: 'Admin: Pricing', description: 'Platform default options: prices, descriptions, included lists, durations, example car models' },
  { name: 'Admin: Bookings', description: 'All bookings (read-only)' },
  { name: 'Admin: People', description: 'Customers and service boys' },
  { name: 'System', description: 'Health check' },
];

export async function registerSwagger(app: FastifyInstance) {
  if (!env.docsEnabled) return;

  await app.register(swagger, {
    openapi: {
      openapi: '3.0.3',
      info: {
        title: 'Vega API',
        version: '1.0.0',
        description:
          'Backend for the Vega service-booking apps (customer, vendor, service boy, admin).\n\n' +
          '**Authenticate:** call `POST /auth/login` (or `/auth/google`), copy `token`, click **Authorize** and paste it.\n\n' +
          'Success responses are plain JSON bodies. Errors are always `{ message, code, errors? }`.',
      },
      servers: [{ url: '/', description: 'This server' }],
      tags: API_TAGS,
      components: {
        securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } },
      },
    },
    transform: jsonSchemaTransform,
  });

  await app.register(swaggerUi, {
    routePrefix: '/docs',
    uiConfig: { docExpansion: 'list', deepLinking: true, persistAuthorization: true, displayRequestDuration: true },
  });
}
