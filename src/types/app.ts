import type { FastifyPluginAsync, FastifyTypeProvider, RawServerDefault } from 'fastify';
import type { z, ZodType } from 'zod';

/**
 * Zod type provider: request params/query/body are validated AND typed from the route's zod schema.
 * Responses are documented (Swagger) but not type-enforced, so handlers can return DB rows freely.
 */
export interface AppTypeProvider extends FastifyTypeProvider {
  validator: this['schema'] extends ZodType ? z.output<this['schema']> : unknown;
  serializer: unknown;
}

/** Every route module is one of these. */
export type AppPlugin = FastifyPluginAsync<Record<never, never>, RawServerDefault, AppTypeProvider>;
