import { z } from 'zod';
import { one, rows } from '../../db/pg';
import { authenticate } from '../../plugins/auth';
import { bearer, errors, IdParams, uuid } from '../../schemas/common';
import type { AppPlugin } from '../../types/app';

const MessageDto = z.object({
  id: uuid, bookingId: uuid, senderId: uuid, senderName: z.string(), senderRole: z.enum(['user', 'vendor', 'serviceBoy', 'admin']),
  senderAvatar: z.string().nullable(), body: z.string(), readAt: z.string().nullable(), createdAt: z.string(),
});
const MessagesQuery = z.object({
  after: z.iso.datetime({ offset: true }).optional().describe('Only messages newer than this (poll with the last `createdAt` you have)'),
  limit: z.coerce.number().int().min(1).max(200).default(100),
});
const BlockDto = z.object({
  isBlocked: z.boolean().describe('One side blocked the other: nobody can write (admins can)'),
  byMe: z.boolean().describe('I did it, so I can also take it back'),
});
const SendBody = z.object({ body: z.string().trim().min(1, 'Please type a message').max(2000) });

/**
 * One chat thread per booking, between the customer, the vendor, the assigned service boy and admins.
 * Refresh the thread every few seconds while the chat screen is open (use `after`).
 */
export const chatRoutes: AppPlugin = async (app) => {
  app.addHook('preValidation', authenticate);
  const base = { tags: ['Chat'], security: bearer };

  app.get('/bookings/:id/messages', {
    schema: {
      ...base,
      summary: 'Messages of a booking (oldest first)',
      description: "Messages from the other people are marked as read when you fetch them. Anyone who is not part of the booking gets 404.",
      params: IdParams,
      querystring: MessagesQuery,
      response: { 200: z.array(MessageDto), ...errors(400, 401, 404) },
    },
  }, async (req) => rows('fn_chat_messages', [req.auth!.id, req.params.id, req.query.after ?? null, req.query.limit]));

  app.post('/bookings/:id/messages', {
    schema: {
      ...base,
      summary: 'Send a message',
      description: 'Words on the list of the admin (`hiddenWords` in the settings) become *****. 403 when one side blocked the other.',
      params: IdParams,
      body: SendBody,
      response: { 201: MessageDto, ...errors(400, 401, 403, 404) },
    },
  }, async (req, reply) => reply.code(201).send(await one('fn_chat_send', [req.auth!.id, req.params.id, req.body.body])));

  app.get('/bookings/:id/block', {
    schema: { ...base, summary: 'Is this chat blocked?', params: IdParams, response: { 200: BlockDto, ...errors(400, 401, 404) } },
  }, async (req) => one('fn_chat_block_get', [req.auth!.id, req.params.id]));

  app.put('/bookings/:id/block', {
    schema: {
      ...base,
      summary: 'Block the other side of the chat, or take it back',
      description: 'Customers block the vendor; vendors and service boys block the customer. It ends the chat for both sides. A customer and a vendor also get no new bookings with each other; open bookings go on.',
      params: IdParams,
      body: z.object({ blocked: z.boolean() }),
      response: { 200: BlockDto, ...errors(400, 401, 403, 404) },
    },
  }, async (req) => one('fn_chat_block_set', [req.auth!.id, req.params.id, req.body.blocked]));
};
