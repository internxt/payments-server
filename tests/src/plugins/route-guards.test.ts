import dayjs from 'dayjs';
import { FastifyRequest } from 'fastify';
import Stripe from 'stripe';
import { loadConfig } from '../../../src/config';
import { ForbiddenError } from '../../../src/errors/Errors';
import { CommitmentLifetimePurchaseError } from '../../../src/errors/PaymentErrors';
import { createRouteGuards } from '../../../src/plugins/route-guards';
import { getCreatedSubscription, getValidUserToken } from '../fixtures';
import { createTestServices } from '../helpers/services-factory';

const config = loadConfig();

describe('Guarding lifetime purchases', () => {
  const { paymentService } = createTestServices();
  const { verifyLifetimePurchaseHook } = createRouteGuards(config, { paymentService });

  const purchaseRequest = (body: { token: string; customerId: string }) =>
    ({ body }) as FastifyRequest<{ Body: { token: string; customerId: string } }>;

  const subscriptionInAnnualCommitment = (startedDaysAgo: number): Stripe.Subscription => {
    const created = getCreatedSubscription({
      status: 'active',
      start_date: dayjs().subtract(startedDaysAgo, 'day').unix(),
    });
    const [item] = created.items.data;
    return {
      ...created,
      items: {
        ...created.items,
        data: [{ ...item, price: { ...item.price, metadata: { annualCommitment: 'true' } } }],
      },
    };
  };

  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('When the token belongs to another customer, then the purchase is rejected before looking at any subscription', async () => {
    const subscriptionsSpy = jest.spyOn(paymentService, 'getActiveSubscriptions').mockResolvedValue([]);

    const request = purchaseRequest({ token: getValidUserToken({ customerId: 'cus_owner' }), customerId: 'cus_other' });

    await expect(verifyLifetimePurchaseHook(request)).rejects.toThrow(ForbiddenError);
    expect(subscriptionsSpy).not.toHaveBeenCalled();
  });

  test('When the customer of the token is past the first month of an annual commitment, then the purchase is rejected', async () => {
    jest.spyOn(paymentService, 'getActiveSubscriptions').mockResolvedValue([subscriptionInAnnualCommitment(90)] as any);

    const request = purchaseRequest({ token: getValidUserToken({ customerId: 'cus_owner' }), customerId: 'cus_owner' });

    await expect(verifyLifetimePurchaseHook(request)).rejects.toThrow(CommitmentLifetimePurchaseError);
  });

  test('When the customer of the token has no subscription, then the purchase is allowed', async () => {
    jest.spyOn(paymentService, 'getActiveSubscriptions').mockResolvedValue([]);

    const request = purchaseRequest({ token: getValidUserToken({ customerId: 'cus_owner' }), customerId: 'cus_owner' });

    await expect(verifyLifetimePurchaseHook(request)).resolves.toBeUndefined();
  });
});
