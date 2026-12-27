import { z } from 'zod';
import { one, rows, scalar } from '../../db/pg';
import { authenticate } from '../../plugins/auth';
import { bearer, errors, IdParams, offsetOf, PagingQuery, uuid } from '../../schemas/common';
import type { AppPlugin } from '../../types/app';

const NotificationDto = z.object({
  id: uuid, type: z.string().describe('e.g. booking_new, booking_placed, booking_confirmed, job_assigned, vendor_application, chat_message'),
  title: z.string(), message: z.string().nullable(), body: z.string().nullable().describe('= message'),
  data: z.record(z.string(), z.unknown()).describe('Ids to open the right screen, e.g. { bookingId, code }'),
  isRead: z.boolean(), readAt: z.string().nullable(), createdAt: z.string(),
});
const ListQuery = PagingQuery.extend({ unread: z.coerce.boolean().optional().describe('true = only unread') });

const toNotification = (n: Record<string, any>) => {
  const { userId: _u, pushState: _s, pushAttempts: _t, pushAfter: _a, ...rest } = n;
  return { ...rest, message: n.body, isRead: n.readAt != null };
};

/** In-app notification feed. The same endpoints serve every role (customer, vendor, service boy, admin). */
export const notificationRoutes: AppPlugin = async (app) => {
  app.addHook('preValidation', authenticate);
  const base = { tags: ['Notifications'], security: bearer };

  app.get('/notifications', {
    schema: { ...base, summary: 'My notifications (newest first)', querystring: ListQuery, response: { 200: z.array(NotificationDto), ...errors(400, 401) } },
  }, async (req) => (await rows('fn_notifications', [req.auth!.id, req.query.unread ?? false, req.query.limit, offsetOf(req.query)])).map(toNotification));

  app.get('/notifications/unread-count', {
    schema: { ...base, summary: 'Number for the bell badge', response: { 200: z.object({ unread: z.number() }), ...errors(401) } },
  }, async (req) => ({ unread: await scalar<number>('fn_notifications_unread_count', [req.auth!.id]) }));

  app.patch('/notifications/:id/read', {
    schema: { ...base, summary: 'Mark one as read', params: IdParams, response: { 200: NotificationDto, ...errors(400, 401, 404) } },
  }, async (req) => toNotification((await one('fn_notification_read', [req.auth!.id, req.params.id]))!));

  app.post('/notifications/read-all', {
    schema: { ...base, summary: 'Mark everything as read', response: { 200: z.object({ updated: z.number() }), ...errors(401) } },
  }, async (req) => ({ updated: await scalar<number>('fn_notifications_read_all', [req.auth!.id]) }));
};
