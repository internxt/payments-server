import { FastifyInstance } from 'fastify';
import jwt from 'jsonwebtoken';
import {
  getCreateSubscriptionResponse,
  getCustomer,
  getExpiredUserToken,
  getLicenseCode,
  getPaymentIntent,
  getUniqueCodes,
  getUser,
  getValidAuthToken,
  getValidUserToken,
  voidPromise,
} from '../fixtures';
import { closeServerAndDatabase, initializeServerAndDatabase } from '../utils/initializeServer';
import { PaymentService } from '../../../src/services/payment.service';
import { CommitmentPlanChangeError, CustomerNotFoundError } from '../../../src/errors/PaymentErrors';
import { loadConfig } from '../../../src/config';
import { assertUser } from '../../../src/utils/assertUser';
import CacheService from '../../../src/services/cache.service';
import Stripe from 'stripe';
import { LicenseCodesService } from '../../../src/services/licenseCodes.service';
import { StripeAdapter } from '../../../src/infrastructure/adapters/stripe.adapter';
import { Customer } from '../../../src/infrastructure/domain/entities/customer';
import { UserType } from '../../../src/core/users/User';
import { getPriceEntity, getSubscriptionEntity } from '../entity.fixtures';
import { UsersService } from '../../../src/services/users.service';
import { StripePrices } from '../../../src/app/integrations/stripe/prices';

const config = loadConfig();

jest.mock('../../../src/utils/assertUser');
jest.mock('../../../src/services/storage.service', () => {
  const actualModule = jest.requireActual('../../../src/services/storage.service');

  return {
    ...actualModule,
    getUserStorage: jest.fn().mockImplementation(),
  };
});

let app: FastifyInstance;

beforeAll(async () => {
  app = await initializeServerAndDatabase();
});

afterAll(async () => {
  await closeServerAndDatabase();
});

describe('Payment controller e2e tests', () => {
  describe('Check if the unique code provided by the user is valid', () => {
    it('When the code is already used, then it returns 404 status code', async () => {
      const mockedUniqueCode = getUniqueCodes();

      const response = await app.inject({
        path: '/is-unique-code-available',
        query: { code: mockedUniqueCode.techCult.codes.nonElegible, provider: mockedUniqueCode.techCult.provider },
        method: 'GET',
      });
      expect(response.statusCode).toBe(404);
    });

    it("When the code doesn't exist, then it returns 404 status code", async () => {
      const mockedUniqueCode = getUniqueCodes();

      const response = await app.inject({
        path: '/is-unique-code-available',
        query: { code: mockedUniqueCode.techCult.codes.doesntExist, provider: mockedUniqueCode.techCult.provider },
        method: 'GET',
      });

      expect(response.statusCode).toBe(404);
    });
  });

  describe('Get the user plan', () => {
    test('When the user asks for their plan, then the plan they have is returned', async () => {
      const mockedUser = getUser({ lifetime: true });
      const mockedToken = getValidAuthToken(mockedUser.uuid);
      (assertUser as jest.Mock).mockResolvedValue(mockedUser);
      jest.spyOn(CacheService.prototype, 'getSubscription').mockResolvedValue(null);
      jest.spyOn(UsersService.prototype, 'hasRedeemedCancellationTrial').mockResolvedValue(false);
      jest
        .spyOn(PaymentService.prototype, 'getUserPlan')
        .mockResolvedValue({ type: 'lifetime', productId: 'prod_ultimate', tierId: 'tier_ultimate' });

      const response = await app.inject({
        method: 'GET',
        path: '/subscriptions',
        headers: { authorization: `Bearer ${mockedToken}` },
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toStrictEqual({ type: 'lifetime', productId: 'prod_ultimate', tierId: 'tier_ultimate' });
    });

    test('When the plan of the user cannot be read, then an error is returned', async () => {
      const mockedUser = getUser({ lifetime: true });
      const mockedToken = getValidAuthToken(mockedUser.uuid);
      (assertUser as jest.Mock).mockResolvedValue(mockedUser);
      jest.spyOn(CacheService.prototype, 'getSubscription').mockResolvedValue(null);
      jest.spyOn(UsersService.prototype, 'hasRedeemedCancellationTrial').mockResolvedValue(false);
      jest.spyOn(PaymentService.prototype, 'getUserPlan').mockRejectedValue(new Error('Database unavailable'));

      const response = await app.inject({
        method: 'GET',
        path: '/subscriptions',
        headers: { authorization: `Bearer ${mockedToken}` },
      });

      expect(response.statusCode).toBe(500);
    });
  });

  describe('Object storage', () => {
    describe('Create customer', () => {
      it('When the user exists, then its ID is returned with the user token', async () => {
        const mockCustomer = getCustomer();
        const getCustomerIdSpy = jest
          .spyOn(PaymentService.prototype, 'getCustomerIdByEmail')
          .mockResolvedValue(mockCustomer);

        const response = await app.inject({
          method: 'GET',
          path: '/object-storage/customer',
          query: {
            customerName: mockCustomer.name as string,
            email: mockCustomer.email as string,
            country: mockCustomer.address?.country as string,
            postalCode: mockCustomer.address?.postal_code as string,
          },
        });

        const responseBody = response.json();
        const decodedToken = jwt.verify(responseBody.token, config.JWT_SECRET) as { customerId: string };

        expect(response.statusCode).toBe(200);
        expect(responseBody.customerId).toBe(mockCustomer.id);
        expect(responseBody.token).toBeDefined();
        expect(getCustomerIdSpy).toHaveBeenCalledWith(mockCustomer.email);
        expect(decodedToken.customerId).toBe(mockCustomer.id);
      });

      it('When the email is missing, then an error indicating so is thrown', async () => {
        const mockedCustomer = getCustomer();

        const response = await app.inject({
          method: 'GET',
          path: '/object-storage/customer',
          query: {
            customerName: mockedCustomer.name as string,
            country: mockedCustomer.address?.country as string,
            postalCode: mockedCustomer.address?.postal_code as string,
          },
        });

        expect(response.statusCode).toBe(400);
      });

      it('When the user does not exists, then a new one is created and the customer Id and token are provided', async () => {
        const mockedCustomer = getCustomer();
        jest
          .spyOn(PaymentService.prototype, 'getCustomerIdByEmail')
          .mockRejectedValue(new CustomerNotFoundError('Customer not found'));
        const createdCustomerSpy = jest
          .spyOn(StripeAdapter.prototype, 'createCustomer')
          .mockResolvedValue(Customer.toDomain(mockedCustomer));

        const response = await app.inject({
          method: 'GET',
          path: '/object-storage/customer',
          query: {
            customerName: mockedCustomer.name as string,
            email: mockedCustomer.email as string,
            country: mockedCustomer.address?.country as string,
            postalCode: mockedCustomer.address?.postal_code as string,
          },
        });

        const responseBody = response.json();

        expect(response.statusCode).toBe(200);
        expect(responseBody.customerId).toBe(mockedCustomer.id);
        expect(responseBody.token).toBeDefined();
        expect(createdCustomerSpy).toHaveBeenCalledWith({
          name: mockedCustomer.name,
          email: mockedCustomer.email,
          address: {
            postalCode: mockedCustomer.address?.postal_code,
            country: mockedCustomer.address?.country,
          },
        });

        const decodedToken = jwt.verify(responseBody.token, config.JWT_SECRET) as { customerId: string };
        expect(decodedToken.customerId).toBe(mockedCustomer.id);
      });

      it('When there is an unexpected error while getting the existing user, then an error indicating so is thrown', async () => {
        const mockedCustomer = getCustomer();
        const unexpectedError = new Error('Random error');
        jest.spyOn(PaymentService.prototype, 'getCustomerIdByEmail').mockRejectedValue(unexpectedError);

        const response = await app.inject({
          method: 'GET',
          path: '/object-storage/customer',
          query: {
            customerName: mockedCustomer.name as string,
            email: mockedCustomer.email as string,
            country: mockedCustomer.address?.country as string,
            postalCode: mockedCustomer.address?.postal_code as string,
          },
        });

        expect(response.statusCode).toBe(500);
      });

      it('When the country and the tax Id are provided and is new customer, then the tax Id is attached to the customer', async () => {
        const mockedCustomer = getCustomer();
        const companyVatId = 'ES123456789';
        jest
          .spyOn(PaymentService.prototype, 'getCustomerIdByEmail')
          .mockRejectedValue(new CustomerNotFoundError('Customer not found'));
        jest.spyOn(StripeAdapter.prototype, 'createCustomer').mockResolvedValue(Customer.toDomain(mockedCustomer));
        const attachVatIdSpy = jest
          .spyOn(PaymentService.prototype, 'getVatIdAndAttachTaxIdToCustomer')
          .mockImplementation(voidPromise);

        const response = await app.inject({
          method: 'GET',
          path: '/object-storage/customer',
          query: {
            customerName: mockedCustomer.name as string,
            email: mockedCustomer.email as string,
            country: mockedCustomer.address?.country as string,
            postalCode: mockedCustomer.address?.postal_code as string,
            companyVatId,
          },
        });

        const responseBody = response.json();

        expect(response.statusCode).toBe(200);
        expect(responseBody).toStrictEqual({
          customerId: mockedCustomer.id,
          token: getValidUserToken({ customerId: mockedCustomer.id }),
        });
        expect(attachVatIdSpy).toHaveBeenCalled();
        expect(attachVatIdSpy).toHaveBeenCalledWith(mockedCustomer.id, mockedCustomer.address?.country, companyVatId);
      });
    });

    describe('Create subscription', () => {
      it('When the user wants to create a sub for object storage, then the subscription is created successfully with the additional taxes', async () => {
        const mockedUser = getUser();
        const token = getValidUserToken({ customerId: mockedUser.customerId });
        const subResponse = getCreateSubscriptionResponse();

        const createSubscriptionSpy = jest
          .spyOn(PaymentService.prototype, 'createSubscription')
          .mockResolvedValue(subResponse);
        jest.spyOn(StripeAdapter.prototype, 'shouldCalculateTaxForCustomer').mockResolvedValue(true);

        const body = {
          customerId: mockedUser.customerId,
          priceId: 'price_id',
          token,
        };

        const response = await app.inject({
          method: 'POST',
          path: '/object-storage/subscription',
          body,
        });

        const responseBody = response.json();

        expect(response.statusCode).toBe(200);
        expect(responseBody).toStrictEqual(subResponse);
        expect(createSubscriptionSpy).toHaveBeenCalledWith({
          customerId: mockedUser.customerId,
          priceId: 'price_id',
          additionalOptions: {
            automatic_tax: {
              enabled: true,
            },
          },
        });
      });

      it('When the user wants to create a subscription with promotional code, then the promotional code is applied', async () => {
        const mockedUser = getUser();
        const token = getValidUserToken({ customerId: mockedUser.customerId });
        const promoCodeName = 'obj-sotrage-promo-code-name';
        const subResponse = getCreateSubscriptionResponse();

        const createSubscriptionSpy = jest
          .spyOn(PaymentService.prototype, 'createSubscription')
          .mockResolvedValue(subResponse);
        jest.spyOn(StripeAdapter.prototype, 'shouldCalculateTaxForCustomer').mockResolvedValue(true);

        const body = {
          customerId: mockedUser.customerId,
          priceId: 'price_id',
          token,
          promoCodeId: promoCodeName,
        };

        const response = await app.inject({
          method: 'POST',
          path: '/object-storage/subscription',
          body,
        });

        const responseBody = response.json();

        expect(response.statusCode).toBe(200);
        expect(createSubscriptionSpy).toHaveBeenCalledWith({
          customerId: mockedUser.customerId,
          priceId: 'price_id',
          promoCodeId: promoCodeName,
          additionalOptions: {
            automatic_tax: {
              enabled: true,
            },
          },
        });
        expect(responseBody).toStrictEqual(subResponse);
      });

      it('When the user token has expired, then the subscription is rejected', async () => {
        const mockedUser = getUser();

        const response = await app.inject({
          method: 'POST',
          path: '/object-storage/subscription',
          body: {
            customerId: mockedUser.customerId,
            priceId: 'price_id',
            token: getExpiredUserToken({ customerId: mockedUser.customerId }),
          },
        });

        expect(response.statusCode).toBe(403);
      });

      it('When the user token belongs to another customer, then the subscription is rejected', async () => {
        const mockedUser = getUser();
        const createSubscriptionSpy = jest.spyOn(PaymentService.prototype, 'createSubscription');
        createSubscriptionSpy.mockClear();

        const response = await app.inject({
          method: 'POST',
          path: '/object-storage/subscription',
          body: {
            customerId: mockedUser.customerId,
            priceId: 'price_id',
            token: getValidUserToken({ customerId: 'cus_another_customer' }),
          },
        });

        expect(response.statusCode).toBe(403);
        expect(createSubscriptionSpy).not.toHaveBeenCalled();
      });

      it('When the user token is not provided, then an error indicating so is thrown', async () => {
        const mockedUser = getUser();
        const subResponse = getCreateSubscriptionResponse();

        jest.spyOn(PaymentService.prototype, 'createSubscription').mockResolvedValue(subResponse);

        const body = {
          customerId: mockedUser.customerId,
          priceId: 'price_id',
        };

        const response = await app.inject({
          method: 'POST',
          path: '/object-storage/subscription',
          body,
        });

        expect(response.statusCode).toBe(400);
      });
    });
  });

  describe('Payment method verification', () => {
    describe('The payment intent is created correctly', () => {
      it('When the payment intent is created and verified, then there is no client secret returned', async () => {
        const paymentMethod = 'pm_123';
        const priceId = 'price_id';
        const mockedUser = getUser();
        const mockedPaymentIntent = getPaymentIntent({
          status: 'requires_capture',
        });
        const token = jwt.sign(
          {
            customerId: mockedUser.customerId,
          },
          config.JWT_SECRET,
        );
        const paymentIntentSpy = jest
          .spyOn(PaymentService.prototype, 'paymentIntent')
          .mockResolvedValue(mockedPaymentIntent as unknown as Stripe.Response<Stripe.PaymentIntent>);

        const response = await app.inject({
          method: 'POST',
          path: '/payment-method-verification',
          body: {
            customerId: mockedUser.customerId,
            token,
            paymentMethod,
            priceId,
          },
        });

        const responseBody = response.json();

        expect(response.statusCode).toBe(200);
        expect(responseBody).toStrictEqual({
          intentId: mockedPaymentIntent.id,
          verified: true,
        });
        expect(paymentIntentSpy).toHaveBeenCalledWith(mockedUser.customerId, 'eur', 100, {
          metadata: {
            type: 'object-storage',
            priceId,
          },
          description: 'Card verification charge',
          capture_method: 'manual',
          setup_future_usage: 'off_session',
          allowed_payment_method_types: ['card', 'paypal'],
          payment_method: paymentMethod,
        });
      });

      it('When the payment intent needs an additional step (such as 3D secure), then the client secret is returned to allow the user finish the process', async () => {
        const paymentMethod = 'pm_123';
        const priceId = 'price_id';
        const mockedUser = getUser();
        const mockedPaymentIntent = getPaymentIntent();
        const token = jwt.sign(
          {
            customerId: mockedUser.customerId,
          },
          config.JWT_SECRET,
        );
        const paymentIntentSpy = jest
          .spyOn(PaymentService.prototype, 'paymentIntent')
          .mockResolvedValue(mockedPaymentIntent as unknown as Stripe.Response<Stripe.PaymentIntent>);

        const response = await app.inject({
          method: 'POST',
          path: '/payment-method-verification',
          body: {
            customerId: mockedUser.customerId,
            token,
            paymentMethod,
            priceId,
          },
        });

        const responseBody = response.json();

        expect(response.statusCode).toBe(200);
        expect(responseBody).toStrictEqual({
          intentId: mockedPaymentIntent.id,
          verified: false,
          clientSecret: mockedPaymentIntent.client_secret,
        });
        expect(paymentIntentSpy).toHaveBeenCalledWith(mockedUser.customerId, 'eur', 100, {
          metadata: {
            type: 'object-storage',
            priceId,
          },
          description: 'Card verification charge',
          capture_method: 'manual',
          setup_future_usage: 'off_session',
          allowed_payment_method_types: ['card', 'paypal'],
          payment_method: paymentMethod,
        });
      });
    });

    it('When the user token has expired, then the verification is rejected', async () => {
      const mockedUser = getUser();

      const response = await app.inject({
        method: 'POST',
        path: '/payment-method-verification',
        body: {
          customerId: mockedUser.customerId,
          token: getExpiredUserToken({ customerId: mockedUser.customerId }),
          paymentMethod: 'pm_123',
          priceId: 'price_id',
        },
      });

      expect(response.statusCode).toBe(403);
    });

    it('When the customer ID from the user token does not match with the real user customer ID, then an error indicating so is thrown', async () => {
      const mockedUser = getUser();
      const priceId = 'price_id';
      const token = jwt.sign(
        {
          customerId: 'cus_123',
        },
        config.JWT_SECRET,
      );

      const response = await app.inject({
        method: 'POST',
        path: '/payment-method-verification',
        body: {
          customerId: mockedUser.customerId,
          token,
          paymentMethod: 'pm_123',
          priceId,
        },
      });

      expect(response.statusCode).toBe(403);
    });
  });

  describe('Redeem license codes', () => {
    test('When the code and provider are valid, then the code is redeemed', async () => {
      const mockedUser = getUser();
      const mockedLicenseCode = getLicenseCode();
      const mockedToken = getValidAuthToken(
        mockedUser.uuid,
        { owners: [] },
        {
          name: 'John',
          lastname: 'Doe',
          email: 'example@inxt.com',
        },
      );
      const licenseCodesServiceSpy = jest.spyOn(LicenseCodesService.prototype, 'redeem').mockResolvedValue();

      const response = await app.inject({
        method: 'POST',
        path: '/licenses',
        headers: {
          authorization: `Bearer ${mockedToken}`,
        },
        body: {
          code: mockedLicenseCode.code,
          provider: mockedLicenseCode.provider,
        },
      });

      expect(response.statusCode).toBe(200);
      expect(licenseCodesServiceSpy).toHaveBeenCalledWith({
        user: {
          name: 'John Doe',
          email: 'example@inxt.com',
          uuid: mockedUser.uuid,
        },
        code: mockedLicenseCode.code,
        provider: mockedLicenseCode.provider,
      });
    });
  });

  describe('Get prices', () => {
    test('When no currency is provided, then EUR is used and prices are returned', async () => {
      const mockedPriceEntity = getPriceEntity({ currency: 'eur', type: UserType.Individual, interval: 'year' });
      const expectedResponse = {
        id: mockedPriceEntity.id,
        productId: mockedPriceEntity.productId,
        currency: mockedPriceEntity.currency,
        amount: mockedPriceEntity.amount,
        bytes: mockedPriceEntity.bytes,
        interval: mockedPriceEntity.interval,
        tierId: null,
        planName: null,
      };

      const getPricesSpy = jest.spyOn(StripePrices.prototype, 'listAvailable').mockResolvedValue([mockedPriceEntity]);

      const response = await app.inject({ method: 'GET', path: '/prices' });

      expect(response.statusCode).toBe(200);
      expect(getPricesSpy).toHaveBeenCalledWith('eur');
      expect(response.json()).toStrictEqual([expectedResponse]);
    });

    test('When a valid currency is provided, then prices are returned in that currency', async () => {
      const mockedPriceEntity = getPriceEntity({ currency: 'usd', type: UserType.Individual });
      const expectedResponse = {
        id: mockedPriceEntity.id,
        productId: mockedPriceEntity.productId,
        currency: mockedPriceEntity.currency,
        amount: mockedPriceEntity.amount,
        bytes: mockedPriceEntity.bytes,
        interval: mockedPriceEntity.interval,
        tierId: null,
        planName: null,
      };

      const getPricesSpy = jest.spyOn(StripePrices.prototype, 'listAvailable').mockResolvedValue([mockedPriceEntity]);

      const response = await app.inject({ method: 'GET', path: '/prices?currency=usd' });

      const body = response.json();

      expect(response.statusCode).toBe(200);
      expect(getPricesSpy).toHaveBeenCalledWith('usd');
      expect(body).toStrictEqual([expectedResponse]);
    });

    test('When an unsupported currency is provided, then a bad request error is returned', async () => {
      const response = await app.inject({ method: 'GET', path: '/prices?currency=xyz' });

      expect(response.statusCode).toBe(400);
      expect(response.json()).toStrictEqual({ message: 'Bad request' });
    });

    test('When there are business prices, then only individual prices are returned', async () => {
      const individualPrice = getPriceEntity({ type: UserType.Individual });
      const businessPrice = getPriceEntity({ type: UserType.Business });

      jest.spyOn(StripePrices.prototype, 'listAvailable').mockResolvedValue([individualPrice, businessPrice]);

      const response = await app.inject({ method: 'GET', path: '/prices' });
      const responseBody = response.json();

      expect(response.statusCode).toBe(200);
      expect(responseBody).toHaveLength(1);
      expect(responseBody[0].id).toBe(individualPrice.id);
    });

    test('When a price has an annual commitment, then the interval is returned as year', async () => {
      const mockedPriceEntity = getPriceEntity({ commitmentPlan: true, interval: 'month' });

      jest.spyOn(StripePrices.prototype, 'listAvailable').mockResolvedValue([mockedPriceEntity]);

      const response = await app.inject({ method: 'GET', path: '/prices' });

      const body = response.json();

      expect(response.statusCode).toBe(200);
      expect(body[0].interval).toBe('year');
    });

    test('When a price grants a plan, then it is returned with its tier and plan name', async () => {
      const premiumPrice = getPriceEntity({
        type: UserType.Individual,
        interval: 'year',
        tierId: 'tier_premium',
        planName: 'premium',
      });
      jest.spyOn(PaymentService.prototype, 'getPrices').mockResolvedValue([premiumPrice]);

      const response = await app.inject({ method: 'GET', path: '/prices' });

      expect(response.statusCode).toBe(200);
      expect(response.json()[0]).toMatchObject({ tierId: 'tier_premium', planName: 'premium' });
    });
  });

  describe('Cancel early charge', () => {
    test('When the user wants to cancel the sub early, then we charge the 50% of the remaining amount', async () => {
      const mockedClientSecret = 'client_secret_123';
      const mockedUser = getUser();
      const mockedToken = getValidAuthToken(mockedUser.uuid);
      const mockedSubscriptionEntity = getSubscriptionEntity();

      jest.spyOn(PaymentService.prototype, 'getActiveSubscriptionEntity').mockResolvedValue(mockedSubscriptionEntity);
      jest.spyOn(PaymentService.prototype, 'createEarlyCancellationCharge').mockResolvedValue({
        clientSecret: mockedClientSecret,
      });

      const response = await app.inject({
        method: 'POST',
        path: '/subscriptions/cancel-early-charge',
        headers: {
          authorization: `Bearer ${mockedToken}`,
        },
      });

      const body = response.json();

      expect(response.statusCode).toBe(200);
      expect(body).toStrictEqual({ clientSecret: mockedClientSecret });
    });
  });

  describe('Change the subscription plan', () => {
    const changePlan = async (body: Record<string, string>) => {
      const mockedUser = getUser();
      (assertUser as jest.Mock).mockResolvedValue(mockedUser);
      return app.inject({
        method: 'PUT',
        path: '/subscriptions',
        headers: { authorization: `Bearer ${getValidAuthToken(mockedUser.uuid)}` },
        body,
      });
    };

    test('When the user is in the middle of an annual commitment, then the change is rejected as a conflict', async () => {
      jest
        .spyOn(PaymentService.prototype, 'updateSubscriptionPrice')
        .mockRejectedValue(new CommitmentPlanChangeError());

      const response = await changePlan({ price_id: 'price_new' });

      expect(response.statusCode).toBe(409);
    });

    test('When an app still sends a coupon with the change, then the plan is changed without it', async () => {
      const changeSpy = jest
        .spyOn(PaymentService.prototype, 'updateSubscriptionPrice')
        .mockResolvedValue({ is3DSecureRequired: false, clientSecret: '' });
      jest.spyOn(UsersService.prototype, 'hasRedeemedCancellationTrial').mockResolvedValue(false);
      jest.spyOn(PaymentService.prototype, 'getUserSubscription').mockResolvedValue({ type: 'free' });

      const response = await changePlan({ price_id: 'price_new', couponCode: 'coupon_1' });

      expect(response.statusCode).toBe(200);
      expect(changeSpy).toHaveBeenCalledWith(
        { customerId: expect.any(String), priceId: 'price_new' },
        UserType.Individual,
      );
    });
  });

  describe('Reactivate subscription', () => {
    test('When the user reverts a scheduled cancellation, then the subscription is reactivated and a 204 is returned', async () => {
      const mockedUser = getUser();
      const mockedToken = getValidAuthToken(mockedUser.uuid);
      const mockedSubscriptionEntity = getSubscriptionEntity();

      (assertUser as jest.Mock).mockResolvedValue(mockedUser);
      jest.spyOn(PaymentService.prototype, 'getActiveSubscriptionEntity').mockResolvedValue(mockedSubscriptionEntity);
      const reactivateSpy = jest.spyOn(PaymentService.prototype, 'reactivateSubscription').mockResolvedValue();

      const response = await app.inject({
        method: 'POST',
        path: '/subscriptions/reactivate',
        headers: {
          authorization: `Bearer ${mockedToken}`,
        },
      });

      expect(response.statusCode).toBe(204);
      expect(reactivateSpy).toHaveBeenCalledWith(mockedSubscriptionEntity.id);
    });
  });
});
