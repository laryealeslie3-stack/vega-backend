import Stripe from 'stripe';
import { one, rows, scalar } from '../../db/pg';
import { AppError } from '../../utils/errors';
import { cardPayments, fromCents, stripe, toCents } from '../../utils/stripe';

/**
 * Card payments. The database decides what a payment means for a booking; this file talks to Stripe.
 * Every step can safely run twice: the app, Stripe's webhook and the minute check may all report the same payment.
 */

export async function startCardPayment(userId: string, bookingId: string) {
  const s = stripe();
  let start = (await one<{ total: number; code: string; openRef: string | null; attempt: number }>('fn_payment_start', [userId, bookingId]))!;
  let intent: Stripe.PaymentIntent | null = null;
  if (start.openRef) {
    intent = await s.paymentIntents.retrieve(start.openRef);
    if (intent.status === 'succeeded') {
      await apply(intent);
      throw new AppError(409, 'ALREADY_PAID', 'This booking is already paid');
    }
    if (intent.status === 'canceled') {
      await scalar('fn_payment_closed', [intent.id]);
      start = (await one('fn_payment_start', [userId, bookingId]))!;
      intent = null;
    }
  }
  if (!intent) {
    intent = await s.paymentIntents.create(
      {
        amount: toCents(start.total),
        currency: 'usd',
        allowed_payment_method_types: ['card'],
        description: `Vega booking ${start.code}`,
        metadata: { bookingId, bookingCode: start.code },
      },
      // two taps at once get the same payment from Stripe
      { idempotencyKey: `booking-${bookingId}-${start.attempt}` },
    );
    await scalar('fn_payment_add', [bookingId, intent.id, start.total]);
  }
  return { clientSecret: intent.client_secret!, publishableKey: cardPayments().publishableKey!, amount: start.total };
}

/** Writes a payment that Stripe confirmed into the books, and sends the money back when the booking no longer needs it */
async function apply(intent: Stripe.PaymentIntent) {
  if (intent.currency !== 'usd') return;
  const res = await one<{ bookingId: string; refund: boolean }>('fn_payment_succeeded', [intent.id, fromCents(intent.amount_received)]);
  if (res?.refund) await refund(intent.id);
}

async function refund(ref: string) {
  try {
    const r = await stripe().refunds.create({ payment_intent: ref }, { idempotencyKey: `refund-${ref}` });
    if (r.status === 'failed' || r.status === 'canceled') await scalar('fn_payment_refund_failed', [ref, r.failure_reason ?? r.status]);
    else await scalar('fn_payment_refunded', [ref]);
  } catch (err) {
    const e = err as { code?: string; type?: string; message?: string };
    if (e.code === 'charge_already_refunded') await scalar('fn_payment_refunded', [ref]);
    // Stripe says no: trying again gives the same answer, so an admin has to look. Anything else (network) is tried again.
    else if (e.type === 'StripeInvalidRequestError') await scalar('fn_payment_refund_failed', [ref, e.message ?? 'refused']);
    else throw err;
  }
}

async function settle(p: { ref: string; status: string; close: boolean }) {
  if (p.status === 'succeeded') return refund(p.ref);
  let intent = await stripe().paymentIntents.retrieve(p.ref);
  if (p.close && !['succeeded', 'canceled', 'processing'].includes(intent.status)) {
    try {
      intent = await stripe().paymentIntents.cancel(p.ref);
    } catch {
      intent = await stripe().paymentIntents.retrieve(p.ref); // it was paid at this very moment
    }
  }
  if (intent.status === 'succeeded') await apply(intent);
  else if (intent.status === 'canceled') await scalar('fn_payment_closed', [p.ref]);
}

/**
 * Brings the card payments of one booking (or all open ones) in line with Stripe: finished payments are recorded,
 * payments of cancelled bookings are closed or refunded. Never throws; what fails now is tried again a minute later.
 */
export async function settlePayments(bookingId: string | null = null) {
  if (!cardPayments().cardEnabled) return;
  for (const p of await rows<{ ref: string; status: string; close: boolean }>('fn_payments_to_settle', [bookingId])) {
    try {
      await settle(p);
    } catch (err) {
      console.error(`[payments] ${p.ref} not settled yet:`, (err as Error).message);
    }
  }
}

/** Every minute: payments we did not hear about, refunds that did not go through, and card bookings nobody paid */
export function startPaymentCheck() {
  let running = false;
  const timer = setInterval(async () => {
    if (running) return;
    running = true;
    try {
      await settlePayments();
      await scalar('fn_bookings_expire_unpaid');
    } catch (err) {
      console.error('[payments] check failed:', (err as Error).message);
    } finally {
      running = false;
    }
  }, 60_000);
  timer.unref();
  return () => clearInterval(timer);
}

const refOf = (x: string | { id: string } | null) => (typeof x === 'string' ? x : x?.id);

/** A message from Stripe whose signature was checked */
export async function handleStripeEvent(event: Stripe.Event) {
  switch (event.type) {
    case 'payment_intent.succeeded':
      await apply(event.data.object);
      break;
    case 'payment_intent.canceled':
      await scalar('fn_payment_closed', [event.data.object.id]);
      break;
    case 'charge.refunded': // also when refunded by hand in the Stripe dashboard
      if (event.data.object.refunded) await scalar('fn_payment_refunded', [refOf(event.data.object.payment_intent)]);
      break;
    case 'refund.failed':
      await scalar('fn_payment_refund_failed', [refOf(event.data.object.payment_intent), event.data.object.failure_reason ?? 'failed']);
      break;
  }
  await scalar('fn_stripe_event_seen', [event.id, event.type]);
}
