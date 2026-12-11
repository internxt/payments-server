import Stripe from 'stripe';

const STRIPE_API_VERSION = '2026-09-30.endive';

export const createStripeClient = ({ secretKey, appVersion }: { secretKey: string; appVersion: string }): Stripe => {
  return new Stripe(secretKey, {
    apiVersion: STRIPE_API_VERSION,
    maxNetworkRetries: 2,
    timeout: 30000,
    appInfo: {
      name: 'internxt-payments',
      version: appVersion,
    },
  });
};
