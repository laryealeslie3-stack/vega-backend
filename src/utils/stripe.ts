import Stripe from 'stripe';
import { env } from '../config/env';
import { AppError } from './errors';

/** The parts of Stripe this backend uses; tests put a stand-in behind it */
export type StripeClient = Pick<Stripe, 'paymentIntents' | 'refunds' | 'webhooks'>;

let client: StripeClient | null = env.STRIPE_SECRET_KEY ? new Stripe(env.STRIPE_SECRET_KEY, { maxNetworkRetries: 2, timeout: 20_000 }) : null;
let publishableKey = env.STRIPE_PUBLISHABLE_KEY ?? null;

/** For automated tests only */
export function useStripe(fake: StripeClient, key = 'pk_test_fake') {
  client = fake;
  publishableKey = key;
}

export const cardPayments = () => (client && publishableKey ? { cardEnabled: true, publishableKey } : { cardEnabled: false, publishableKey: null });

export function stripe(): StripeClient {
  if (!client || !publishableKey) throw new AppError(503, 'CARD_UNAVAILABLE', 'Card payments are not available right now. Please choose to pay after the service.');
  return client;
}

export const toCents = (amount: number) => Math.round(amount * 100);
export const fromCents = (cents: number) => cents / 100;
