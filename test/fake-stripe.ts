// A stand-in for Stripe for the automated tests (also used by the app's tests). No network, no real account.
import { randomUUID } from 'crypto';
import Stripe from 'stripe';
import type { StripeClient } from '../src/utils/stripe';

export function fakeStripe() {
  const intents = new Map<string, any>();
  const refunds: { payment_intent: string }[] = [];
  const seen = new Map<string, any>(); // idempotency keys
  const state = { refundError: null as Error | null };
  const once = (key: string | undefined, make: () => any) => {
    if (key && seen.has(key)) return seen.get(key);
    const made = make();
    if (key) seen.set(key, made);
    return made;
  };
  const get = (id: string) => {
    const intent = intents.get(id);
    if (!intent) throw new Error(`No such payment_intent: ${id}`);
    return intent;
  };
  const client = {
    paymentIntents: {
      create: async (p: any, o: any) => once(o?.idempotencyKey, () => {
        const id = `pi_${randomUUID().replace(/-/g, '')}`;
        const intent = { id, object: 'payment_intent', ...p, client_secret: `${id}_secret_x`, status: 'requires_payment_method', amount_received: 0 };
        intents.set(id, intent);
        return intent;
      }),
      retrieve: async (id: string) => ({ ...get(id) }),
      cancel: async (id: string) => {
        const intent = get(id);
        if (intent.status === 'succeeded') throw new Error('You cannot cancel this PaymentIntent because it has a status of succeeded.');
        intent.status = 'canceled';
        return { ...intent };
      },
    },
    refunds: {
      create: async (p: any, o: any) => {
        if (state.refundError) throw state.refundError;
        return once(o?.idempotencyKey, () => {
          refunds.push(p);
          return { id: `re_${refunds.length}`, status: 'succeeded' };
        });
      },
    },
    webhooks: new Stripe('sk_test_fake').webhooks,
  } as unknown as StripeClient;
  return {
    client, intents, refunds, state,
    /** What happens when the customer completes the payment form */
    pay(clientSecret: string) {
      const intent = get(clientSecret.split('_secret_')[0]);
      if (intent.status === 'canceled') throw new Error('This payment was cancelled');
      Object.assign(intent, { status: 'succeeded', amount_received: intent.amount });
      return intent;
    },
  };
}
