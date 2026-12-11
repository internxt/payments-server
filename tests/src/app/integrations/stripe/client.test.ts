import { createStripeClient } from '../../../../../src/app/integrations/stripe/client';

describe('Creating the Stripe client', () => {
  const stripe = createStripeClient({ secretKey: 'sk_test_client', appVersion: '1.2.3' });

  test('When the client is created, then it uses the Stripe API version the app is built for', () => {
    expect(stripe.getApiField('version')).toBe('2026-09-30.endive');
  });

  test('When a request to Stripe fails because of the network, then it is retried twice', () => {
    expect(stripe.getMaxNetworkRetries()).toBe(2);
  });

  test('When Stripe takes too long to answer, then the request gives up after 30 seconds', () => {
    expect(stripe.getApiField('timeout')).toBe(30000);
  });

  test('When the client calls Stripe, then it identifies itself as this app and version', () => {
    expect(stripe.getAppInfoAsString()).toBe('internxt-payments/1.2.3');
  });
});
