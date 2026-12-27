import type Stripe from 'stripe';
import { z } from 'zod';
import { env } from '../../config/env';
import { one, rows, scalar } from '../../db/pg';
import { authenticate, authorize } from '../../plugins/auth';
import { strictLimit } from '../../plugins/security';
import { BookingDto } from '../../schemas/booking';
import { bearer, errors, IdParams, MessageBody, uuid } from '../../schemas/common';
import type { AppPlugin } from '../../types/app';
import { AppError, badRequest } from '../../utils/errors';
import { cardPayments, stripe } from '../../utils/stripe';
import { getSettings, toBooking } from '../bookings/mapper';
import { handleStripeEvent, settlePayments, startCardPayment } from './service';

const CardPaymentDto = z.object({
  clientSecret: z.string().describe("Opens Stripe's payment form in the app"),
  publishableKey: z.string(),
  amount: z.number().describe('USD'),
});
export const VendorBalanceDto = z.object({
  vendorId: uuid, vendorName: z.string(),
  cardJobs: z.number(), cardAmount: z.number().describe("The vendor's share of jobs paid by card (Vega has the money)"),
  cashJobs: z.number(), cashAmount: z.number().describe('Commission, platform fee and tax of jobs paid in cash (the vendor has the money)'),
  balance: z.number().describe('cardAmount - cashAmount. Above zero: Vega pays the vendor; below zero: the vendor pays Vega'),
  unpaidJobs: z.number(), unpaidAmount: z.number().describe('Completed jobs the customer has not paid yet'),
  lastSettledAt: z.string().nullable(),
});

export const paymentRoutes: AppPlugin = async (app) => {
  const base = { tags: ['Payments'] };

  app.get('/payments/config', {
    schema: { ...base, summary: 'Can customers pay by card?', response: { 200: z.object({ cardEnabled: z.boolean(), publishableKey: z.string().nullable() }) } },
  }, async () => cardPayments());

  const customer: AppPlugin = async (c) => {
    c.addHook('preValidation', authenticate);
    c.addHook('preValidation', authorize('user'));

    c.post('/bookings/:id/pay', {
      config: { rateLimit: strictLimit(20) },
      schema: {
        ...base, security: bearer,
        summary: 'Pay my booking by card',
        description: 'For a booking that waits for its card payment (`payment_pending`) or a completed one that is not paid yet. The amount always comes from the booking. After the payment form closes, call `POST /bookings/{id}/payment/check`.',
        params: IdParams,
        response: { 200: CardPaymentDto, ...errors(400, 401, 403, 404, 409, 429) },
      },
    }, async (req) => startCardPayment(req.auth!.id, req.params.id));

    c.post('/bookings/:id/payment/check', {
      config: { rateLimit: strictLimit(30) },
      schema: {
        ...base, security: bearer,
        summary: 'Ask Stripe whether my booking is paid, and return the booking',
        params: IdParams,
        response: { 200: BookingDto, ...errors(400, 401, 403, 404, 429) },
      },
    }, async (req) => {
      const mine = () => one('fn_booking_get', [req.params.id, req.auth!.id, null, null]);
      if (!(await mine())) throw new AppError(404, 'NOT_FOUND', 'Booking not found');
      await settlePayments(req.params.id);
      return toBooking((await mine())!, (await getSettings()).timezone);
    });
  };
  await app.register(customer);

  const webhook: AppPlugin = async (hook) => {
    // The signature covers the exact bytes Stripe sent, so this route reads the body unparsed
    hook.addContentTypeParser('application/json', { parseAs: 'buffer' }, (_req, body, done) => done(null, body));
    hook.post('/payments/webhook', {
      config: { rateLimit: false },
      schema: { ...base, summary: 'Messages from Stripe', description: 'Called by Stripe only. Needs `STRIPE_WEBHOOK_SECRET`.', response: { 200: z.object({ received: z.literal(true) }), ...errors(400) } },
    }, async (req) => {
      if (!env.STRIPE_WEBHOOK_SECRET) throw new AppError(503, 'WEBHOOK_NOT_CONFIGURED', 'STRIPE_WEBHOOK_SECRET is not set');
      let event: Stripe.Event;
      try {
        event = stripe().webhooks.constructEvent(req.body as Buffer, String(req.headers['stripe-signature'] ?? ''), env.STRIPE_WEBHOOK_SECRET);
      } catch {
        throw badRequest('Invalid signature', 'INVALID_SIGNATURE');
      }
      await handleStripeEvent(event);
      return { received: true };
    });
  };
  await app.register(webhook);
};

/** Who owes whom, per vendor. Vega pays the vendors outside the app; here the admin records it. */
export const adminPaymentRoutes: AppPlugin = async (app) => {
  const base = { tags: ['Admin: Payments'], security: bearer };
  app.get('/admin/vendor-balances', {
    schema: { ...base, summary: 'What Vega owes each vendor, or the vendor owes Vega', response: { 200: z.array(VendorBalanceDto), ...errors(401, 403) } },
  }, async () => rows('fn_vendor_balances', [null]));

  app.post('/admin/vendors/:id/settle', {
    schema: {
      ...base,
      summary: 'Record that the balance with a vendor was paid',
      description: 'No money moves: it was paid by bank transfer or cash. `amount` is the balance the admin saw; 409 when it changed meanwhile.',
      params: IdParams,
      body: z.object({ amount: z.number() }),
      response: { 200: MessageBody, ...errors(400, 401, 403, 404, 409) },
    },
  }, async (req) => {
    await scalar('fn_admin_vendor_settle', [req.auth!.id, req.params.id, req.body.amount]);
    return { message: 'Recorded' };
  });
};
