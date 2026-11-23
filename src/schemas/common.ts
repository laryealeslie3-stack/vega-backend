import { z } from 'zod';

export const uuid = z.string().uuid();
export const IdParams = z.object({ id: uuid.describe('Record ID (UUID)') });

export const PagingQuery = z.object({
  page: z.coerce.number().int().min(1).default(1).describe('Page number, starting at 1'),
  limit: z.coerce.number().int().min(1).max(100).default(50).describe('Page size (max 100)'),
  offset: z.coerce.number().int().min(0).optional().describe('Rows to skip. When given it is used instead of `page`'),
});
export const offsetOf = (q: { page: number; limit: number; offset?: number }) => q.offset ?? (q.page - 1) * q.limit;

export const ErrorBody = z
  .object({
    message: z.string().describe('Human readable message'),
    code: z.string().describe('Machine readable code, e.g. VALIDATION_ERROR, UNAUTHORIZED, NOT_FOUND'),
    errors: z.unknown().optional().describe('Field errors for VALIDATION_ERROR: { field: [messages] }'),
    detail: z.string().optional().describe('Development only (never in production): the underlying reason of a 500/503'),
  })
  .describe('Error');

export const MessageBody = z.object({ message: z.string() });

const ERROR_TEXT: Record<number, string> = {
  400: 'Validation / bad request',
  401: 'Missing, invalid or expired token',
  403: 'Not allowed for this account or role',
  404: 'Not found',
  409: 'Conflict with current state',
  429: 'Too many requests',
  503: 'Service not configured',
};

/** Error responses to merge into a route's `response` map, e.g. `...errors(400, 401)` */
export const errors = (...codes: number[]) =>
  Object.fromEntries(codes.map((c) => [c, ErrorBody.describe(ERROR_TEXT[c] ?? 'Error')])) as Record<number, typeof ErrorBody>;

/** Marks a route as requiring `Authorization: Bearer <access token>` in Swagger */
export const bearer = [{ bearerAuth: [] }];

export const NoContent = z.null().describe('No content');
