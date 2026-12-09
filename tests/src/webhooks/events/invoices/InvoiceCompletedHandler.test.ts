import Stripe from 'stripe';
import { AxiosError } from 'axios';

import { SUBSCRIPTION_EARLY_CANCELLATION_KEY } from '../../../../../src/constants';
import { UserType } from '../../../../../src/core/users/User';
import { BadRequestError, NotFoundError } from '../../../../../src/errors/Errors';
import {
  NotFoundSubscriptionError,
  RevokedPurchaseError,
  UnlinkedCustomerError,
  UserNotFoundError,
} from '../../../../../src/errors/PaymentErrors';
import { CouponNotBeingTrackedError } from '../../../../../src/errors/UsersErrors';
import { PreCreatedUserNotFoundError } from '../../../../../src/errors/PreCreatedUsersErrors';
import { Customer } from '../../../../../src/infrastructure/domain/entities/customer';
import { Subscription } from '../../../../../src/infrastructure/domain/entities/subscription';
import Logger from '../../../../../src/Logger';
import { TierNotFoundError } from '../../../../../src/services/tiers.service';
import { InvoiceCompletedHandlerPayload } from '../../../../../src/webhooks/events/invoices/InvoiceCompletedHandler';
import { PlanToApply } from '../../../../../src/core/users/ResolvePlanToApply';
import { getCustomer, getInvoice, getPrice, getProduct, getUser, newTier, voidPromise } from '../../../fixtures';
import { createTestServices } from '../../../helpers/services-factory';
import { getPreCreatedUser } from '../../../entity.fixtures';

function axiosErrorWithStatus(status: number): AxiosError {
  const error = new AxiosError('Request failed');
  error.response = { status } as AxiosError['response'];

  return error;
}

const {
  stripe,
  invoiceCompletedHandler,
  applyUserTier,
  tiersService,
  usersService,
  paymentService,
  objectStorageWebhookHandler,
  preCreatedUserService,
  stripeAdapter,
} = createTestServices();

beforeEach(() => {
  jest.clearAllMocks();
  jest.restoreAllMocks();
  jest.spyOn(preCreatedUserService, 'get').mockResolvedValue(getPreCreatedUser());
  jest.spyOn(preCreatedUserService, 'sendSetupEmail').mockImplementation(voidPromise);
});

afterEach(() => jest.restoreAllMocks());

const mockStripeLineItems = (
  invoice: Stripe.Invoice,
  { planType, productType }: { planType?: string; productType?: string } = {},
) => {
  const priceDetails = invoice.lines.data[0].pricing?.price_details;
  const price = getPrice({
    id: priceDetails?.price as string,
    metadata: { maxSpaceBytes: '1099511627776', ...(planType && { planType }) },
    product: getProduct({ params: { id: priceDetails?.product, metadata: productType ? { type: productType } : {} } }),
  });
  const lineItems = invoice.lines.data.map((line) => ({
    ...line,
    pricing: { ...line.pricing, price_details: { price, product: (price.product as Stripe.Product).id } },
  }));
  jest.spyOn(stripe.products, 'retrieve').mockResolvedValue(price.product as any);
  jest.spyOn(stripe.invoices, 'listLineItems').mockResolvedValue({ data: lineItems } as any);
  return (price.product as Stripe.Product).id;
};

describe('Testing the handler when an invoice is completed', () => {
  describe('Processing a paid invoice', () => {
    const customer = getCustomer({ id: 'cus_buyer', email: 'buyer@internxt.com' });
    const user = getUser({ id: 'buyer-id', customerId: 'cus_buyer', uuid: 'buyer-uuid' });

    const runPurchase = async ({
      planType,
      productType,
      activeSubscription = 'sub_current',
      userInPayments = true,
      linkedToAnotherCustomer = false,
      storedCustomerId = 'cus_buyer',
      purchasedTier = null,
      appliedPlan = { billingType: 'subscription', tier: null, maxSpaceBytes: 1099511627776 },
    }: {
      planType?: string;
      productType?: string;
      activeSubscription?: string | null;
      userInPayments?: boolean;
      linkedToAnotherCustomer?: boolean;
      storedCustomerId?: string;
      purchasedTier?: ReturnType<typeof newTier> | null;
      appliedPlan?: PlanToApply;
    }) => {
      const invoice = getInvoice({ customer: customer.id, status: 'paid' });
      mockStripeLineItems(invoice, { planType, productType });
      jest
        .spyOn(usersService, 'findUserByEmail')
        .mockResolvedValue({ data: { uuid: user.uuid, email: customer.email } } as any);
      jest.spyOn(usersService, 'findUserByCustomerID').mockImplementation(async () => {
        if (!userInPayments) throw new UserNotFoundError();
        return user;
      });
      let paymentsUserExists = userInPayments || linkedToAnotherCustomer;
      jest.spyOn(usersService, 'findUserByUuid').mockImplementation(async () => {
        if (!paymentsUserExists) throw new UserNotFoundError();
        return { ...user, customerId: storedCustomerId };
      });
      jest.spyOn(usersService, 'storeCouponUsedByUser').mockResolvedValue();
      jest.spyOn(paymentService, 'getActiveSubscriptionEntity').mockImplementation(async () => {
        if (!activeSubscription) throw new NotFoundSubscriptionError('No subscription');
        return { id: activeSubscription } as Subscription;
      });
      jest.spyOn(tiersService, 'getTierProductsByProductsId').mockImplementation(async () => {
        if (!purchasedTier) throw new TierNotFoundError('No tier');
        return purchasedTier;
      });

      const effects = {
        updateUser: jest.spyOn(usersService, 'updateUser').mockResolvedValue(),
        insertUser: jest.spyOn(usersService, 'insertUser').mockImplementation(async () => {
          paymentsUserExists = true;
        }),
        cancelSubscription: jest.spyOn(stripeAdapter, 'cancelSubscription').mockResolvedValue(),
        apply: jest.spyOn(applyUserTier, 'apply').mockResolvedValue(appliedPlan),
        warn: jest.spyOn(Logger, 'warn'),
      };

      const run = invoiceCompletedHandler.run({
        customer: Customer.toDomain(customer),
        invoice,
        status: 'paid',
      });

      return { ...effects, invoice, run };
    };

    test('When a subscription is paid but Stripe does not show it as active yet, then nothing is applied and the error makes Stripe retry', async () => {
      const effects = await runPurchase({ planType: 'subscription', activeSubscription: null });

      await expect(effects.run).rejects.toThrow(NotFoundError);
      expect(effects.apply).not.toHaveBeenCalled();
    });

    test('When a lifetime is paid but the buyer cannot be found, then their subscription is not cancelled', async () => {
      jest.spyOn(usersService, 'findUserByEmail').mockRejectedValue(new Error('Drive is down'));
      jest.spyOn(usersService, 'findUserByCustomerID').mockRejectedValue(new UserNotFoundError());
      const invoice = getInvoice({ customer: customer.id, status: 'paid' });
      mockStripeLineItems(invoice, { planType: 'one_time' });
      const cancelSpy = jest.spyOn(stripeAdapter, 'cancelSubscription').mockResolvedValue();

      await expect(
        invoiceCompletedHandler.run({ customer: Customer.toDomain(customer), invoice, status: 'paid' }),
      ).rejects.toThrow(NotFoundError);

      expect(cancelSpy).not.toHaveBeenCalled();
    });

    test('When the invoice is not paid, then nothing is applied to the user', async () => {
      const invoice = getInvoice({ status: 'open' });
      const applySpy = jest.spyOn(applyUserTier, 'apply');

      await invoiceCompletedHandler.run({ customer: Customer.toDomain(getCustomer()), invoice, status: 'open' });

      expect(applySpy).not.toHaveBeenCalled();
    });

    test('When the invoice has no price, then an error indicating so is thrown', async () => {
      const invoice = getInvoice({ status: 'paid' });
      jest.spyOn(stripe.invoices, 'listLineItems').mockResolvedValue({ data: [{ pricing: null }] } as any);

      await expect(
        invoiceCompletedHandler.run({ customer: Customer.toDomain(getCustomer()), invoice, status: 'paid' }),
      ).rejects.toThrow(NotFoundError);
    });

    test('When the invoice is for object storage, then the object storage account is reactivated and no tier is applied', async () => {
      const invoice = getInvoice({ status: 'paid' });
      mockStripeLineItems(invoice, { productType: UserType.ObjectStorage });
      const reactivateSpy = jest
        .spyOn(objectStorageWebhookHandler, 'reactivateObjectStorageAccount')
        .mockResolvedValue();
      const applySpy = jest.spyOn(applyUserTier, 'apply');

      await invoiceCompletedHandler.run({ customer: Customer.toDomain(getCustomer()), invoice, status: 'paid' });

      expect(reactivateSpy).toHaveBeenCalled();
      expect(applySpy).not.toHaveBeenCalled();
    });

    test('When a subscription is paid, then the tier of the individual user is applied and no subscription is cancelled', async () => {
      const effects = await runPurchase({ planType: 'subscription' });
      await effects.run;

      expect(effects.apply).toHaveBeenCalledWith(
        { ...user, email: 'buyer@internxt.com' },
        { billingType: 'subscription', invoiceId: effects.invoice.id },
      );
      expect(effects.cancelSubscription).not.toHaveBeenCalled();
    });

    test('When a lifetime is paid by a user with an active subscription, then the subscription is cancelled once the lifetime is applied so its cancellation does not downgrade the user', async () => {
      const effects = await runPurchase({
        planType: 'one_time',
        activeSubscription: 'sub_current',
        appliedPlan: { billingType: 'lifetime', tier: null, maxSpaceBytes: 1099511627776 },
      });
      await effects.run;

      expect(effects.apply).toHaveBeenCalledWith(
        { ...user, email: 'buyer@internxt.com' },
        { billingType: 'lifetime', invoiceId: effects.invoice.id },
      );
      expect(effects.cancelSubscription).toHaveBeenCalledWith('sub_current');
      expect(effects.apply.mock.invocationCallOrder[0]).toBeLessThan(
        effects.cancelSubscription.mock.invocationCallOrder[0],
      );
    });

    test('When a lifetime is paid but its plan cannot be applied, then the subscription is kept', async () => {
      const effects = await runPurchase({ planType: 'one_time', activeSubscription: 'sub_current' });
      effects.apply.mockRejectedValue(new BadRequestError('Lifetime not found'));

      await expect(effects.run).rejects.toThrow(BadRequestError);

      expect(effects.cancelSubscription).not.toHaveBeenCalled();
    });

    test('When the lifetime was refunded or disputed before the invoice is processed, then it is skipped and the subscription is kept', async () => {
      const effects = await runPurchase({ planType: 'one_time', activeSubscription: 'sub_current' });
      effects.apply.mockRejectedValue(new RevokedPurchaseError(effects.invoice.id));

      await expect(effects.run).resolves.toStrictEqual({
        status: 'skipped',
        reason: 'Purchase was refunded or disputed',
      });
      expect(effects.cancelSubscription).not.toHaveBeenCalled();
    });

    test('When a lifetime price has spaces around its plan type, then it is still treated as a lifetime', async () => {
      const effects = await runPurchase({
        planType: ' one_time',
        activeSubscription: 'sub_current',
        appliedPlan: { billingType: 'lifetime', tier: null, maxSpaceBytes: 1099511627776 },
      });
      await effects.run;

      expect(effects.cancelSubscription).toHaveBeenCalledWith('sub_current');
    });

    test('When the buyer is stored with another Stripe customer, then the tier is worked out for the customer who paid', async () => {
      const effects = await runPurchase({ planType: 'subscription', storedCustomerId: 'cus_older_account' });
      await effects.run;

      expect(effects.apply).toHaveBeenCalledWith(expect.objectContaining({ customerId: 'cus_buyer' }), {
        billingType: 'subscription',
        invoiceId: effects.invoice.id,
      });
    });

    test('When a lifetime is paid by a user without a subscription, then nothing is cancelled', async () => {
      const effects = await runPurchase({ planType: 'one_time', activeSubscription: null });
      await effects.run;

      expect(effects.cancelSubscription).not.toHaveBeenCalled();
      expect(effects.apply).toHaveBeenCalled();
    });

    test.each(['subscription', 'one_time'])(
      'When a business plan (%s) is paid, then it is skipped without touching the user because business plans are no longer supported',
      async (planType) => {
        const effects = await runPurchase({ planType, productType: UserType.Business });

        await expect(effects.run).resolves.toStrictEqual({
          status: 'skipped',
          reason: 'Business plans are no longer supported',
        });
        expect(effects.apply).not.toHaveBeenCalled();
        expect(effects.updateUser).not.toHaveBeenCalled();
        expect(effects.insertUser).not.toHaveBeenCalled();
        expect(effects.cancelSubscription).not.toHaveBeenCalled();
      },
    );

    test('When an individual plan is paid, then the invoice is reported as processed', async () => {
      const effects = await runPurchase({ planType: 'subscription' });

      await expect(effects.run).resolves.toStrictEqual({ status: 'processed' });
    });

    test('When the buyer is already known by payments, then their user is kept linked to the buyer', async () => {
      const effects = await runPurchase({ planType: 'subscription' });
      await effects.run;

      expect(effects.updateUser).toHaveBeenCalledWith('cus_buyer', { uuid: 'buyer-uuid' });
      expect(effects.insertUser).not.toHaveBeenCalled();
    });

    test('When the buyer is not known by payments yet, then their user is created before applying the tier', async () => {
      const effects = await runPurchase({ planType: 'subscription', userInPayments: false });
      await effects.run;

      expect(effects.insertUser).toHaveBeenCalledWith({ customerId: 'cus_buyer', uuid: 'buyer-uuid', lifetime: false });
      expect(effects.apply).toHaveBeenCalled();
    });

    test('When the buyer pays from a Stripe customer that is not the one linked to their user, then it fails with a clear error and nothing is applied', async () => {
      const effects = await runPurchase({
        planType: 'one_time',
        userInPayments: false,
        linkedToAnotherCustomer: true,
        storedCustomerId: 'cus_linked',
      });

      await expect(effects.run).rejects.toThrow(UnlinkedCustomerError);
      expect(effects.insertUser).not.toHaveBeenCalled();
      expect(effects.apply).not.toHaveBeenCalled();
      expect(effects.cancelSubscription).not.toHaveBeenCalled();
    });

    test('When the bought tier ends up applied, then no warning is logged', async () => {
      const premium = newTier({ id: 'premium' });

      const effects = await runPurchase({
        planType: 'subscription',
        purchasedTier: premium,
        appliedPlan: { billingType: 'subscription', tier: premium, maxSpaceBytes: 1000 },
      });
      await effects.run;

      expect(effects.warn).not.toHaveBeenCalled();
    });

    test('When the bought tier is not the one applied, like a subscription bought by a lifetime user, then a warning is logged and the applied tier is kept', async () => {
      const essential = newTier({ id: 'essential' });
      const lifetimeUltimate = newTier({ id: 'lifetime_ultimate', billingType: 'lifetime' });

      const effects = await runPurchase({
        planType: 'subscription',
        purchasedTier: essential,
        appliedPlan: { billingType: 'lifetime', tier: lifetimeUltimate, maxSpaceBytes: 5000 },
      });
      await effects.run;

      expect(effects.warn).toHaveBeenCalledTimes(1);
      expect(effects.apply).toHaveBeenCalledTimes(1);
    });
  });

  describe('Account setup email', () => {
    const runPurchaseBy = async (preCreatedUser?: ReturnType<typeof getPreCreatedUser>) => {
      const mockedCustomer = getCustomer();
      const mockedInvoice = getInvoice({ customer: mockedCustomer.id, status: 'paid' });
      const mockedTier = newTier();
      const mockedUser = getUser();

      mockStripeLineItems(mockedInvoice, { planType: 'subscription' });
      jest.spyOn(tiersService, 'getTierProductsByProductsId').mockResolvedValue(mockedTier);
      jest
        .spyOn(invoiceCompletedHandler as any, 'getUserUuid')
        .mockResolvedValue({ uuid: preCreatedUser?.uuid ?? mockedUser.uuid, preCreatedUser });
      jest.spyOn(invoiceCompletedHandler as any, 'upsertPaymentsUser').mockResolvedValue(undefined);
      jest
        .spyOn(paymentService, 'getActiveSubscriptionEntity')
        .mockResolvedValue({ id: 'sub_current' } as Subscription);
      jest.spyOn(usersService, 'findUserByUuid').mockResolvedValue(mockedUser);
      jest.spyOn(invoiceCompletedHandler as any, 'handleUserCouponRelationship').mockResolvedValue(undefined);
      jest
        .spyOn(applyUserTier, 'apply')
        .mockResolvedValue({ billingType: 'subscription', tier: mockedTier, maxSpaceBytes: 1000 });
      const sendSetupEmailSpy = jest.spyOn(preCreatedUserService, 'sendSetupEmail').mockImplementation(voidPromise);
      const getPreCreatedUserSpy = jest.spyOn(preCreatedUserService, 'get');

      await invoiceCompletedHandler.run({
        customer: Customer.toDomain(mockedCustomer),
        invoice: mockedInvoice,
        status: mockedInvoice.status as string,
      });

      return { sendSetupEmailSpy, getPreCreatedUserSpy, mockedTier };
    };

    test('When the buyer was found as a pre-created user, then the setup email is requested for it with the plan name', async () => {
      const preCreatedUser = getPreCreatedUser();
      const { sendSetupEmailSpy, mockedTier } = await runPurchaseBy(preCreatedUser);

      expect(sendSetupEmailSpy).toHaveBeenCalledWith(preCreatedUser.uuid, mockedTier.label);
    });

    test('When the buyer is not a pre-created user, then the gateway is not asked about pre-created users nor setup emails', async () => {
      const { sendSetupEmailSpy, getPreCreatedUserSpy } = await runPurchaseBy();

      expect(sendSetupEmailSpy).not.toHaveBeenCalled();
      expect(getPreCreatedUserSpy).not.toHaveBeenCalled();
    });
  });

  describe('Invoice for early cancellation', () => {
    test('When the invoices is for early cancellation, then the subscription is cancelled and early returned', async () => {
      const mockedInvoice = getInvoice({
        status: 'paid',
        metadata: {
          type: SUBSCRIPTION_EARLY_CANCELLATION_KEY,
          subscriptionId: 'sub_123',
        },
      });

      const invoiceCompletedHandlerPayload: InvoiceCompletedHandlerPayload = {
        customer: Customer.toDomain(getCustomer()),
        invoice: mockedInvoice,
        status: mockedInvoice.status as string,
      };

      jest.spyOn(stripeAdapter, 'getSubscription').mockResolvedValue({ status: 'active' } as Subscription);
      const cancelSubscriptionSpy = jest.spyOn(stripeAdapter, 'cancelSubscription').mockResolvedValue();

      await expect(invoiceCompletedHandler.run(invoiceCompletedHandlerPayload)).resolves.toStrictEqual({
        status: 'processed',
      });

      expect(cancelSubscriptionSpy).toHaveBeenCalledWith(mockedInvoice.metadata?.subscriptionId as string);
    });

    test('When the early cancellation invoice arrives again and the subscription is already cancelled, then it is skipped without cancelling it again', async () => {
      const mockedInvoice = getInvoice({
        status: 'paid',
        metadata: {
          type: SUBSCRIPTION_EARLY_CANCELLATION_KEY,
          subscriptionId: 'sub_123',
        },
      });
      jest.spyOn(stripeAdapter, 'getSubscription').mockResolvedValue({ status: 'canceled' } as Subscription);
      const cancelSubscriptionSpy = jest.spyOn(stripeAdapter, 'cancelSubscription').mockResolvedValue();

      await expect(
        invoiceCompletedHandler.run({
          customer: Customer.toDomain(getCustomer()),
          invoice: mockedInvoice,
          status: 'paid',
        }),
      ).resolves.toStrictEqual({ status: 'skipped', reason: 'Subscription is already cancelled' });

      expect(cancelSubscriptionSpy).not.toHaveBeenCalled();
    });
  });

  describe('User Data Processing', () => {
    test('When user is found by email, then it should return user unique Id', async () => {
      const mockedCustomer = getCustomer({
        email: 'test@inxt.com',
      });
      const mockedUser = getUser({
        customerId: mockedCustomer.id,
      });
      jest.spyOn(usersService, 'findUserByEmail').mockResolvedValue({
        data: {
          email: mockedCustomer.email as string,
          uuid: mockedUser.uuid,
        },
      });

      const getUserUuid = invoiceCompletedHandler['getUserUuid'].bind(invoiceCompletedHandler);
      const result = await getUserUuid(mockedCustomer.id, mockedCustomer.email as string);

      expect(result).toStrictEqual({
        uuid: mockedUser.uuid,
      });
    });

    test('When user is not found by email but found by customer ID, then it should return user unique Id', async () => {
      const mockedCustomer = getCustomer({
        email: undefined,
      });
      const mockedUser = getUser({
        customerId: mockedCustomer.id,
      });
      const findByCustomerIdSpy = jest.spyOn(usersService, 'findUserByCustomerID').mockResolvedValue(mockedUser);

      const getUserUuid = invoiceCompletedHandler['getUserUuid'].bind(invoiceCompletedHandler);
      const result = await getUserUuid(mockedCustomer.id, mockedCustomer.email);

      expect(result).toStrictEqual({
        uuid: mockedUser.uuid,
      });
      expect(findByCustomerIdSpy).toHaveBeenCalled();
    });

    test('When user is not found by email or customer ID, then an error indicating so is thrown', async () => {
      const mockedCustomer = getCustomer({
        email: undefined,
      });
      jest.spyOn(usersService, 'findUserByCustomerID').mockRejectedValue(new Error());

      const getUserUuid = invoiceCompletedHandler['getUserUuid'].bind(invoiceCompletedHandler);

      await expect(getUserUuid(mockedCustomer.id, mockedCustomer.email)).rejects.toThrow(NotFoundError);
    });

    test('When the user is not found by email but exists as a pre-created user, then their unique Id is used', async () => {
      const mockedCustomer = getCustomer({
        email: 'test@inxt.com',
      });
      const mockedPreCreatedUser = getPreCreatedUser();
      jest.spyOn(usersService, 'findUserByEmail').mockRejectedValue(axiosErrorWithStatus(404));
      jest.spyOn(preCreatedUserService, 'get').mockResolvedValue(mockedPreCreatedUser);
      const findByCustomerIdSpy = jest.spyOn(usersService, 'findUserByCustomerID');

      const getUserUuid = invoiceCompletedHandler['getUserUuid'].bind(invoiceCompletedHandler);
      const result = await getUserUuid(mockedCustomer.id, mockedCustomer.email as string);

      expect(result).toStrictEqual({ uuid: mockedPreCreatedUser.uuid, preCreatedUser: mockedPreCreatedUser });
      expect(findByCustomerIdSpy).not.toHaveBeenCalled();
    });

    test('When the user is not found by email and there is no pre-created user either, then the local lookup by customer ID is used', async () => {
      const mockedCustomer = getCustomer({
        email: 'test@inxt.com',
      });
      const mockedUser = getUser({ customerId: mockedCustomer.id });
      jest.spyOn(usersService, 'findUserByEmail').mockRejectedValue(axiosErrorWithStatus(404));
      jest.spyOn(preCreatedUserService, 'get').mockRejectedValue(new PreCreatedUserNotFoundError());
      jest.spyOn(usersService, 'findUserByCustomerID').mockResolvedValue(mockedUser);

      const getUserUuid = invoiceCompletedHandler['getUserUuid'].bind(invoiceCompletedHandler);
      const result = await getUserUuid(mockedCustomer.id, mockedCustomer.email as string);

      expect(result).toStrictEqual({ uuid: mockedUser.uuid });
    });

    test('When looking up the pre-created user fails for any other reason, then the error propagates so the webhook is retried', async () => {
      const mockedCustomer = getCustomer({
        email: 'test@inxt.com',
      });
      const unexpectedError = new Error('Gateway is down');
      jest.spyOn(usersService, 'findUserByEmail').mockRejectedValue(axiosErrorWithStatus(404));
      jest.spyOn(preCreatedUserService, 'get').mockRejectedValue(unexpectedError);
      const findByCustomerIdSpy = jest.spyOn(usersService, 'findUserByCustomerID');

      const getUserUuid = invoiceCompletedHandler['getUserUuid'].bind(invoiceCompletedHandler);

      await expect(getUserUuid(mockedCustomer.id, mockedCustomer.email as string)).rejects.toThrow(unexpectedError);
      expect(findByCustomerIdSpy).not.toHaveBeenCalled();
    });
  });

  describe('User-Coupon Relationship', () => {
    test('When lifetime plan has discount, then it should store coupon from line item', async () => {
      const mockedUser = getUser();
      const mockedInvoice = getInvoice({
        lines: {
          data: [
            {
              discounts: [
                {
                  source: { type: 'coupon', coupon: 'mocked-coupon' },
                } as any,
              ],
            },
          ],
        },
      });
      jest.spyOn(usersService, 'findUserByUuid').mockResolvedValue(mockedUser);
      const storeCouponUsedByUserSpy = jest.spyOn(usersService, 'storeCouponUsedByUser').mockResolvedValue();

      const handleUserCouponRelationship =
        invoiceCompletedHandler['handleUserCouponRelationship'].bind(invoiceCompletedHandler);
      await handleUserCouponRelationship({
        userUuid: mockedUser.uuid,
        invoice: mockedInvoice,
        invoiceLineItem: mockedInvoice.lines.data[0],
        isLifetimePlan: true,
      });

      expect(storeCouponUsedByUserSpy).toHaveBeenCalledWith(mockedUser, 'mocked-coupon');
    });

    test('When subscription plan has discount, then it should store coupon from invoice', async () => {
      const mockedUser = getUser();
      const mockedInvoice = getInvoice({
        discounts: [
          {
            source: { type: 'coupon', coupon: 'mocked-coupon' },
          } as any,
        ],
      });
      jest.spyOn(usersService, 'findUserByUuid').mockResolvedValue(mockedUser);
      const storeCouponUsedByUserSpy = jest.spyOn(usersService, 'storeCouponUsedByUser').mockResolvedValue();

      const handleUserCouponRelationship =
        invoiceCompletedHandler['handleUserCouponRelationship'].bind(invoiceCompletedHandler);
      await handleUserCouponRelationship({
        userUuid: mockedUser.uuid,
        invoice: mockedInvoice,
        invoiceLineItem: mockedInvoice.lines.data[0],
        isLifetimePlan: false,
      });

      expect(storeCouponUsedByUserSpy).toHaveBeenCalledWith(mockedUser, 'mocked-coupon');
    });

    test('When no discount exists, then the flow continues', async () => {
      const mockedUser = getUser();
      const mockedInvoice = getInvoice({
        discounts: [],
      });
      const mockedInvoiceLineItem = {
        ...mockedInvoice.lines.data[0],
        discounts: [],
      };
      jest.spyOn(usersService, 'findUserByUuid').mockResolvedValue(mockedUser);
      const storeCouponUsedByUserSpy = jest.spyOn(usersService, 'storeCouponUsedByUser').mockResolvedValue();

      const handleUserCouponRelationship =
        invoiceCompletedHandler['handleUserCouponRelationship'].bind(invoiceCompletedHandler);
      await handleUserCouponRelationship({
        userUuid: mockedUser.uuid,
        invoice: mockedInvoice,
        invoiceLineItem: mockedInvoiceLineItem,
        isLifetimePlan: false,
      });

      expect(storeCouponUsedByUserSpy).not.toHaveBeenCalled();
    });

    test('When the coupon code is not tracked, then an error is caught and the flow continues without storing the coupon', async () => {
      const mockedUser = getUser();
      const mockedInvoice = getInvoice({
        discounts: [
          {
            source: { type: 'coupon', coupon: 'mocked-coupon' },
          } as any,
        ],
      });
      jest.spyOn(usersService, 'findUserByUuid').mockResolvedValue(mockedUser);
      const storeCouponUsedByUserSpy = jest
        .spyOn(usersService, 'storeCouponUsedByUser')
        .mockRejectedValue(new CouponNotBeingTrackedError('Coupon not tracked'));
      const loggerSpy = jest.spyOn(Logger, 'error');

      const handleUserCouponRelationship =
        invoiceCompletedHandler['handleUserCouponRelationship'].bind(invoiceCompletedHandler);
      await expect(
        handleUserCouponRelationship({
          userUuid: mockedUser.uuid,
          invoice: mockedInvoice,
          invoiceLineItem: mockedInvoice.lines.data[0],
          isLifetimePlan: false,
        }),
      ).resolves.not.toThrow();
      expect(storeCouponUsedByUserSpy).toHaveBeenCalledWith(mockedUser, 'mocked-coupon');
      expect(loggerSpy).not.toHaveBeenCalled();
    });

    test('When an unexpected error occurs while storing the coupon, then an error is logged and is thrown', async () => {
      const randomError = new Error('Random error');
      const mockedUser = getUser();
      const mockedInvoice = getInvoice({
        discounts: [
          {
            source: { type: 'coupon', coupon: 'mocked-coupon' },
          } as any,
        ],
      });
      jest.spyOn(usersService, 'findUserByUuid').mockResolvedValue(mockedUser);
      const storeCouponUsedByUserSpy = jest.spyOn(usersService, 'storeCouponUsedByUser').mockRejectedValue(randomError);
      const loggerSpy = jest.spyOn(Logger, 'error');

      const handleUserCouponRelationship =
        invoiceCompletedHandler['handleUserCouponRelationship'].bind(invoiceCompletedHandler);
      await expect(
        handleUserCouponRelationship({
          userUuid: mockedUser.uuid,
          invoice: mockedInvoice,
          invoiceLineItem: mockedInvoice.lines.data[0],
          isLifetimePlan: false,
        }),
      ).rejects.toThrow(randomError);
      expect(storeCouponUsedByUserSpy).toHaveBeenCalledWith(mockedUser, 'mocked-coupon');
      expect(loggerSpy).toHaveBeenCalledWith(`Error while adding user ${mockedUser.uuid} and coupon: Random error`);
    });
  });
});
