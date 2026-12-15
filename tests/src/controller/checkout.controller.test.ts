import { FastifyInstance } from 'fastify';
import {
  getConfirmationToken,
  getCreatedSubscription,
  getCreateSubscriptionResponse,
  getCustomer,
  getInvoice,
  getPrice,
  getPromoCode,
  getUser,
  getValidAuthToken,
  getValidUserToken,
} from '../fixtures';
import { closeServerAndDatabase, getTestDependencies, initializeServerAndDatabase } from '../utils/initializeServer';
import { UsersService } from '../../../src/services/users.service';
import { PaymentService } from '../../../src/services/payment.service';
import { PaymentIntent } from '../../../src/types/payment';
import { fetchUserStorage } from '../../../src/utils/fetchUserStorage';
import Stripe from 'stripe';
import dayjs from 'dayjs';
import * as verifyRecaptcha from '../../../src/utils/verifyRecaptcha';
import { StripeAdapter } from '../../../src/infrastructure/adapters/stripe.adapter';
import { UserNotFoundError } from '../../../src/errors/PaymentErrors';
import { PreCreatedUserService } from '../../../src/services/preCreatedUser.service';
import { PreCreatedUserStatus } from '../../../src/core/users/PreCreatedUser';
import { CONFIRMATION_TOKEN_MAX_AGE_IN_MINUTES } from '../../../src/constants';
import { Customer } from '../../../src/infrastructure/domain/entities/customer';
import { UserType } from '../../../src/core/users/User';
import { getPreCreatedUser, getPriceEntity } from '../entity.fixtures';
import { AllowedFiatCurrencies } from '../../../src/utils/currency';

jest.mock('../../../src/utils/fetchUserStorage');
jest.mock('ioredis', () => require('ioredis-mock'));

let app: FastifyInstance;

beforeAll(async () => {
  app = await initializeServerAndDatabase();
});

afterAll(async () => {
  await closeServerAndDatabase();
});

beforeEach(() => {
  jest.clearAllMocks();
  jest.restoreAllMocks();
  jest.spyOn(StripeAdapter.prototype, 'shouldCalculateTax').mockReturnValue(true);
  jest.spyOn(StripeAdapter.prototype, 'shouldCalculateTaxForCustomer').mockResolvedValue(true);
});

describe('Checkout controller', () => {
  test('When the jwt verify fails, then an error indicating so is thrown', async () => {
    const userAuthToken = 'invalid_token';

    const response = await app.inject({
      path: '/checkout/customer',
      method: 'POST',
      headers: {
        Authorization: `Bearer ${userAuthToken}`,
      },
    });

    expect(response.statusCode).toBe(401);
  });

  describe('Create customer (POST method)', () => {
    test('when the user exists, then the customer is updated and the id of the customer with its auth token are returned', async () => {
      const mockedUser = getUser();
      const userEmail = 'test@internxt.com';
      const userAuthToken = getValidAuthToken(mockedUser.uuid, undefined, { email: userEmail });
      const userToken = getValidUserToken({ customerId: mockedUser.customerId });
      const captchaToken = 'valid_captcha_token';
      const customerData = {
        customerName: 'John Doe',
        country: 'ES',
        postalCode: '08001',
        captchaToken,
      };

      jest.spyOn(verifyRecaptcha, 'verifyRecaptcha').mockResolvedValue(true);
      jest.spyOn(UsersService.prototype, 'findUserByUuid').mockResolvedValue(mockedUser);
      const updateCustomerSpy = jest.spyOn(StripeAdapter.prototype, 'updateCustomer').mockResolvedValue({} as any);

      const response = await app.inject({
        path: '/checkout/customer',
        method: 'POST',
        body: customerData,
        headers: {
          Authorization: `Bearer ${userAuthToken}`,
        },
      });

      const responseBody = response.json();
      expect(response.statusCode).toBe(200);
      expect(responseBody).toStrictEqual({
        customerId: mockedUser.customerId,
        token: userToken,
      });
      expect(updateCustomerSpy).toHaveBeenCalledWith(mockedUser.customerId, {
        name: customerData.customerName,
        email: userEmail,
        address: {
          postalCode: customerData.postalCode,
          country: customerData.country,
        },
      });
    });

    test('when the user does not exist, then a new customer is created and saved in the database and the customer id and its token are returned', async () => {
      const mockedUser = getUser();
      const userEmail = 'newuser@internxt.com';
      const mockedCustomer = getCustomer({
        id: 'new_customer_id',
        name: 'John Doe',
        email: userEmail,
      });
      const userAuthToken = getValidAuthToken(mockedUser.uuid, undefined, { email: userEmail });
      const userToken = getValidUserToken({ customerId: mockedCustomer.id });
      const captchaToken = 'valid_captcha_token';
      const customerData = {
        customerName: 'John Doe',
        country: 'ES',
        postalCode: '08001',
        captchaToken,
      };

      jest.spyOn(verifyRecaptcha, 'verifyRecaptcha').mockResolvedValue(true);
      jest.spyOn(UsersService.prototype, 'findUserByUuid').mockRejectedValue(new UserNotFoundError());
      const createCustomerSpy = jest
        .spyOn(StripeAdapter.prototype, 'createCustomer')
        .mockResolvedValue(Customer.toDomain(mockedCustomer));
      const insertUserSpy = jest.spyOn(UsersService.prototype, 'insertUser').mockResolvedValue();

      const response = await app.inject({
        path: '/checkout/customer',
        method: 'POST',
        body: customerData,
        headers: {
          Authorization: `Bearer ${userAuthToken}`,
        },
      });

      const responseBody = response.json();
      expect(response.statusCode).toBe(200);
      expect(responseBody).toStrictEqual({
        customerId: mockedCustomer.id,
        token: userToken,
      });
      expect(createCustomerSpy).toHaveBeenCalledWith({
        name: customerData.customerName,
        email: userEmail,
        address: {
          postalCode: customerData.postalCode,
          country: customerData.country,
        },
      });
      expect(insertUserSpy).toHaveBeenCalledWith({
        customerId: mockedCustomer.id,
        uuid: mockedUser.uuid,
        lifetime: false,
      });
    });

    test('when country and vat ID are provided, then the VAT ID is attached to the customer', async () => {
      const mockedUser = getUser();
      const userAuthToken = getValidAuthToken(mockedUser.uuid);
      const userToken = getValidUserToken({ customerId: mockedUser.customerId });
      const captchaToken = 'valid_captcha_token';
      const customerData = {
        customerName: 'Company SL',
        country: 'ES',
        postalCode: '28001',
        captchaToken,
        companyVatId: 'ESB12345678',
      };

      jest.spyOn(verifyRecaptcha, 'verifyRecaptcha').mockResolvedValue(true);
      jest.spyOn(UsersService.prototype, 'findUserByUuid').mockResolvedValue(mockedUser);
      jest.spyOn(StripeAdapter.prototype, 'updateCustomer').mockResolvedValue({} as any);
      const attachVatIdSpy = jest
        .spyOn(PaymentService.prototype, 'getVatIdAndAttachTaxIdToCustomer')
        .mockResolvedValue();

      const response = await app.inject({
        path: '/checkout/customer',
        method: 'POST',
        body: customerData,
        headers: {
          Authorization: `Bearer ${userAuthToken}`,
        },
      });

      const responseBody = response.json();
      expect(response.statusCode).toBe(200);
      expect(responseBody).toStrictEqual({
        customerId: mockedUser.customerId,
        token: userToken,
      });
      expect(attachVatIdSpy).toHaveBeenCalledWith(
        mockedUser.customerId,
        customerData.country,
        customerData.companyVatId,
      );
    });

    test('when country is provided but VAT ID is not, then VAT ID attachment is skipped', async () => {
      const mockedUser = getUser();
      const userAuthToken = getValidAuthToken(mockedUser.uuid);
      const captchaToken = 'valid_captcha_token';
      const customerData = {
        customerName: 'John Doe',
        country: 'ES',
        postalCode: '08001',
        captchaToken,
      };

      jest.spyOn(verifyRecaptcha, 'verifyRecaptcha').mockResolvedValue(true);
      jest.spyOn(UsersService.prototype, 'findUserByUuid').mockResolvedValue(mockedUser);
      jest.spyOn(StripeAdapter.prototype, 'updateCustomer').mockResolvedValue({} as any);
      const attachVatIdSpy = jest.spyOn(PaymentService.prototype, 'getVatIdAndAttachTaxIdToCustomer');

      const response = await app.inject({
        path: '/checkout/customer',
        method: 'POST',
        body: customerData,
        headers: {
          Authorization: `Bearer ${userAuthToken}`,
        },
      });

      expect(response.statusCode).toBe(200);
      expect(attachVatIdSpy).not.toHaveBeenCalled();
    });

    test('when captcha verification fails, then an error indicating so is thrown', async () => {
      const mockedUser = getUser();
      const userAuthToken = getValidAuthToken(mockedUser.uuid);
      const captchaToken = 'invalid_captcha_token';
      const customerData = {
        customerName: 'John Doe',
        country: 'ES',
        postalCode: '08001',
        captchaToken,
      };

      jest.spyOn(verifyRecaptcha, 'verifyRecaptcha').mockResolvedValue(false);
      const findUserSpy = jest.spyOn(UsersService.prototype, 'findUserByUuid');

      const response = await app.inject({
        path: '/checkout/customer',
        method: 'POST',
        body: customerData,
        headers: {
          Authorization: `Bearer ${userAuthToken}`,
        },
      });

      expect(response.statusCode).toBe(403);
      expect(findUserSpy).not.toHaveBeenCalled();
    });
  });

  describe('Create customer without an account (POST method)', () => {
    const buyerEmail = 'buyer@internxt.com';
    const preCreatedUserUuid = 'pre-created-uuid';
    const nowInSeconds = () => Math.floor(Date.now() / 1000);

    const stripeKnowsToken = (params?: Parameters<typeof getConfirmationToken>[0]) => {
      const stripeToken = getConfirmationToken(params);
      const retrieveSpy = jest
        .spyOn(getTestDependencies().stripe.confirmationTokens, 'retrieve')
        .mockResolvedValue(stripeToken as Stripe.Response<Stripe.ConfirmationToken>);
      return { stripeToken, retrieveSpy };
    };

    const driveHasNoPreCreatedUser = () => {
      return jest
        .spyOn(PreCreatedUserService.prototype, 'getOrCreate')
        .mockResolvedValue({ uuid: preCreatedUserUuid, status: PreCreatedUserStatus.AwaitingPayment });
    };

    const buyerHasNoCustomer = () => {
      jest.spyOn(UsersService.prototype, 'findUserByUuid').mockRejectedValue(new UserNotFoundError());
      jest.spyOn(UsersService.prototype, 'insertUser').mockResolvedValue();
      return jest
        .spyOn(StripeAdapter.prototype, 'createCustomer')
        .mockResolvedValue(Customer.toDomain(getCustomer({ id: 'new_customer_id', email: buyerEmail })));
    };

    const createCustomerAnonymously = (body: Record<string, unknown>) =>
      app.inject({
        path: '/checkout/customer',
        method: 'POST',
        body: { country: 'ES', captchaToken: 'valid_captcha_token', ...body },
      });

    beforeEach(() => {
      jest.spyOn(verifyRecaptcha, 'verifyRecaptcha').mockResolvedValue(true);
    });

    test('When the buyer has no account and the confirmation token is valid, then the customer and the pre-created user are created', async () => {
      const { stripeToken } = stripeKnowsToken();
      const createPreCreatedUserSpy = driveHasNoPreCreatedUser();
      const createCustomerSpy = buyerHasNoCustomer();

      const response = await createCustomerAnonymously({ email: buyerEmail, confirmationTokenId: stripeToken.id });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toStrictEqual({
        customerId: 'new_customer_id',
        token: getValidUserToken({ customerId: 'new_customer_id' }),
      });
      expect(createPreCreatedUserSpy).toHaveBeenCalledWith(buyerEmail);
      expect(createCustomerSpy).toHaveBeenCalledTimes(1);
    });

    test('When Drive already has the buyer pre-created awaiting payment, then that user is the one the customer is linked to', async () => {
      const { stripeToken } = stripeKnowsToken();
      const getOrCreatePreCreatedUserSpy = jest
        .spyOn(PreCreatedUserService.prototype, 'getOrCreate')
        .mockResolvedValue({ uuid: preCreatedUserUuid, status: PreCreatedUserStatus.AwaitingPayment });
      const getPreCreatedUserSpy = jest.spyOn(PreCreatedUserService.prototype, 'get');
      const findUserSpy = jest
        .spyOn(UsersService.prototype, 'findUserByUuid')
        .mockRejectedValue(new UserNotFoundError());
      jest.spyOn(UsersService.prototype, 'insertUser').mockResolvedValue();
      jest
        .spyOn(StripeAdapter.prototype, 'createCustomer')
        .mockResolvedValue(Customer.toDomain(getCustomer({ id: 'new_customer_id' })));

      const response = await createCustomerAnonymously({ email: buyerEmail, confirmationTokenId: stripeToken.id });

      expect(response.statusCode).toBe(200);
      expect(getOrCreatePreCreatedUserSpy).toHaveBeenCalledTimes(1);
      expect(getOrCreatePreCreatedUserSpy).toHaveBeenCalledWith(buyerEmail);
      expect(getPreCreatedUserSpy).not.toHaveBeenCalled();
      expect(findUserSpy).toHaveBeenCalledWith(preCreatedUserUuid);
    });

    test('When the same confirmation token is used twice, then the second attempt is rejected and nothing else is created', async () => {
      const { stripeToken } = stripeKnowsToken();
      const createPreCreatedUserSpy = driveHasNoPreCreatedUser();
      const createCustomerSpy = buyerHasNoCustomer();
      await createCustomerAnonymously({ email: buyerEmail, confirmationTokenId: stripeToken.id });

      const response = await createCustomerAnonymously({ email: buyerEmail, confirmationTokenId: stripeToken.id });

      expect(response.statusCode).toBe(403);
      expect(createPreCreatedUserSpy).toHaveBeenCalledTimes(1);
      expect(createCustomerSpy).toHaveBeenCalledTimes(1);
    });

    test.each([
      ['has expired', () => ({ expires_at: nowInSeconds() - 1 })],
      ['was already used for a payment', () => ({ payment_intent: 'pi_already_used' })],
      [
        'is older than the maximum age',
        () => ({ created: nowInSeconds() - (CONFIRMATION_TOKEN_MAX_AGE_IN_MINUTES + 1) * 60 }),
      ],
    ])('When the confirmation token %s, then the request is rejected and nothing is created', async (_, params) => {
      const { stripeToken } = stripeKnowsToken(params());
      const createPreCreatedUserSpy = driveHasNoPreCreatedUser();
      const createCustomerSpy = buyerHasNoCustomer();

      const response = await createCustomerAnonymously({ email: buyerEmail, confirmationTokenId: stripeToken.id });

      expect(response.statusCode).toBe(403);
      expect(createPreCreatedUserSpy).not.toHaveBeenCalled();
      expect(createCustomerSpy).not.toHaveBeenCalled();
    });

    test('When Stripe does not know the confirmation token, then the request is rejected and nothing is created', async () => {
      jest.spyOn(getTestDependencies().stripe.confirmationTokens, 'retrieve').mockRejectedValue(
        new Stripe.errors.StripeInvalidRequestError({
          type: 'invalid_request_error',
          code: 'resource_missing',
          message: 'No such confirmationtoken',
        }),
      );
      const createPreCreatedUserSpy = driveHasNoPreCreatedUser();
      const createCustomerSpy = buyerHasNoCustomer();

      const response = await createCustomerAnonymously({ email: buyerEmail, confirmationTokenId: 'ctoken_unknown' });

      expect(response.statusCode).toBe(403);
      expect(createPreCreatedUserSpy).not.toHaveBeenCalled();
      expect(createCustomerSpy).not.toHaveBeenCalled();
    });

    test('When the confirmation token is missing, then the request is rejected', async () => {
      const createCustomerSpy = buyerHasNoCustomer();

      const response = await createCustomerAnonymously({ email: buyerEmail });

      expect(response.statusCode).toBe(400);
      expect(createCustomerSpy).not.toHaveBeenCalled();
    });

    test('When the email is missing, then the request is rejected', async () => {
      const createCustomerSpy = buyerHasNoCustomer();

      const response = await createCustomerAnonymously({ confirmationTokenId: 'ctoken_123' });

      expect(response.statusCode).toBe(400);
      expect(createCustomerSpy).not.toHaveBeenCalled();
    });

    test('When the email has an invalid format, then the request is rejected', async () => {
      const createCustomerSpy = buyerHasNoCustomer();

      const response = await createCustomerAnonymously({ email: 'not-an-email', confirmationTokenId: 'ctoken_123' });

      expect(response.statusCode).toBe(400);
      expect(createCustomerSpy).not.toHaveBeenCalled();
    });

    test('When the buyer has a pre-created user pending setup, then the request is rejected as a conflict and no customer is created', async () => {
      const { stripeToken } = stripeKnowsToken();
      const pendingEmail = 'pending@internxt.com';
      jest
        .spyOn(PreCreatedUserService.prototype, 'getOrCreate')
        .mockImplementation(async (email) =>
          email === pendingEmail
            ? { uuid: 'pending-uuid', status: PreCreatedUserStatus.PendingSetup }
            : { uuid: preCreatedUserUuid, status: PreCreatedUserStatus.AwaitingPayment },
        );
      const createCustomerSpy = buyerHasNoCustomer();

      const rejectedResponse = await createCustomerAnonymously({
        email: pendingEmail,
        confirmationTokenId: stripeToken.id,
      });

      expect(rejectedResponse.statusCode).toBe(409);
      expect(rejectedResponse.json()).toMatchObject({ code: 'AccountSetupPending' });
      expect(createCustomerSpy).not.toHaveBeenCalled();
    });

    test('When a buyer rejected for pending setup retries with a fresh confirmation token, then the purchase goes through', async () => {
      const { stripeToken: firstToken } = stripeKnowsToken();
      const pendingEmail = 'pending@internxt.com';
      jest
        .spyOn(PreCreatedUserService.prototype, 'getOrCreate')
        .mockImplementation(async (email) =>
          email === pendingEmail
            ? { uuid: 'pending-uuid', status: PreCreatedUserStatus.PendingSetup }
            : { uuid: preCreatedUserUuid, status: PreCreatedUserStatus.AwaitingPayment },
        );
      const createCustomerSpy = buyerHasNoCustomer();

      const rejectedResponse = await createCustomerAnonymously({
        email: pendingEmail,
        confirmationTokenId: firstToken.id,
      });

      const { stripeToken: freshToken } = stripeKnowsToken();
      const retryResponse = await createCustomerAnonymously({
        email: buyerEmail,
        confirmationTokenId: freshToken.id,
      });

      expect(rejectedResponse.statusCode).toBe(409);
      expect(retryResponse.statusCode).toBe(200);
      expect(createCustomerSpy).toHaveBeenCalledTimes(1);
    });

    test('When the user is logged in, then no confirmation token is needed and Stripe is not asked about one', async () => {
      const mockedUser = getUser();
      const userAuthToken = getValidAuthToken(mockedUser.uuid, undefined, { email: buyerEmail });
      const retrieveSpy = jest.spyOn(getTestDependencies().stripe.confirmationTokens, 'retrieve');
      const createCustomerSpy = buyerHasNoCustomer();

      const response = await app.inject({
        path: '/checkout/customer',
        method: 'POST',
        body: { country: 'ES', captchaToken: 'valid_captcha_token' },
        headers: { Authorization: `Bearer ${userAuthToken}` },
      });

      expect(response.statusCode).toBe(200);
      expect(createCustomerSpy).toHaveBeenCalledTimes(1);
      expect(retrieveSpy).not.toHaveBeenCalled();
    });
  });

  describe('Creating a subscription', () => {
    test('When the user wants to create a subscription, test is created successfully', async () => {
      const mockedUser = getUser();
      const mockedPrice = getPrice();
      const mockedSubscriptionResponse = getCreateSubscriptionResponse();
      const mockedCaptchaToken = 'captcha_token';

      const authToken = getValidAuthToken(mockedUser.uuid);
      const userToken = getValidUserToken({ customerId: mockedUser.customerId });

      jest
        .spyOn(StripeAdapter.prototype, 'getPriceById')
        .mockResolvedValue(getPriceEntity({ type: UserType.Individual }));
      jest.spyOn(PaymentService.prototype, 'createSubscription').mockResolvedValue(mockedSubscriptionResponse);
      jest.spyOn(verifyRecaptcha, 'verifyRecaptcha').mockResolvedValue(true);

      const response = await app.inject({
        path: '/checkout/subscription',
        method: 'POST',
        body: {
          customerId: mockedUser.customerId,
          priceId: mockedPrice.id,
          currency: mockedPrice.currency,
          token: userToken,
          captchaToken: mockedCaptchaToken,
        },
        headers: {
          authorization: `Bearer ${authToken}`,
        },
      });

      const responseBody = response.json();

      expect(response.statusCode).toBe(200);
      expect(responseBody).toStrictEqual(mockedSubscriptionResponse);
    });

    describe('Tracking the Google Ads click', () => {
      const subscribe = (gclid?: string) => {
        const mockedUser = getUser();
        const mockedPrice = getPrice();

        jest
          .spyOn(StripeAdapter.prototype, 'getPriceById')
          .mockResolvedValue(getPriceEntity({ type: UserType.Individual }));
        const createSubscriptionSpy = jest
          .spyOn(PaymentService.prototype, 'createSubscription')
          .mockResolvedValue(getCreateSubscriptionResponse());
        jest.spyOn(verifyRecaptcha, 'verifyRecaptcha').mockResolvedValue(true);

        return {
          createSubscriptionSpy,
          response: app.inject({
            path: '/checkout/subscription',
            method: 'POST',
            body: {
              customerId: mockedUser.customerId,
              priceId: mockedPrice.id,
              currency: mockedPrice.currency,
              token: getValidUserToken({ customerId: mockedUser.customerId }),
              captchaToken: 'captcha_token',
              gclid,
            },
            headers: {
              authorization: `Bearer ${getValidAuthToken(mockedUser.uuid)}`,
            },
          }),
        };
      };

      test('When the buyer comes from a Google Ads click, then the click ID is saved in the subscription metadata', async () => {
        const { response, createSubscriptionSpy } = subscribe('gclid_123');

        expect((await response).statusCode).toBe(200);
        expect(createSubscriptionSpy).toHaveBeenCalledWith(
          expect.objectContaining({
            metadata: { gclid: 'gclid_123' },
          }),
        );
      });

      test('When the buyer does not come from a Google Ads click, then no metadata is added to the subscription', async () => {
        const { response, createSubscriptionSpy } = subscribe();

        expect((await response).statusCode).toBe(200);
        expect(createSubscriptionSpy.mock.calls[0][0].metadata).toBeUndefined();
      });
    });

    describe('Handling errors', () => {
      test('When the subscription is a business plan, then an error indicating so is thrown', async () => {
        const mockedUser = getUser();
        const mockedPrice = getPrice();
        const mockedCaptchaToken = 'captcha_token';

        const authToken = getValidAuthToken(mockedUser.uuid);
        const userToken = getValidUserToken({ customerId: mockedUser.customerId });

        jest
          .spyOn(StripeAdapter.prototype, 'getPriceById')
          .mockResolvedValue(getPriceEntity({ type: UserType.Business }));
        jest.spyOn(verifyRecaptcha, 'verifyRecaptcha').mockResolvedValue(true);

        const response = await app.inject({
          path: '/checkout/subscription',
          method: 'POST',
          body: {
            customerId: mockedUser.customerId,
            priceId: mockedPrice.id,
            currency: mockedPrice.currency,
            token: userToken,
            captchaToken: mockedCaptchaToken,
          },
          headers: {
            authorization: `Bearer ${authToken}`,
          },
        });

        expect(response.statusCode).toBe(400);
      });

      test('When the id of the price is not present in the body, then an error indicating so is thrown', async () => {
        const mockedUser = getUser();
        const authToken = getValidAuthToken(mockedUser.uuid);

        const response = await app.inject({
          path: '/checkout/subscription',
          method: 'POST',
          body: {
            customerId: mockedUser.customerId,
          },
          headers: {
            authorization: `Bearer ${authToken}`,
          },
        });

        expect(response.statusCode).toBe(400);
      });

      test('When the id of the customer is not present in the body, then an error indicating so is thrown', async () => {
        const mockedUser = getUser();
        const authToken = getValidAuthToken(mockedUser.uuid);

        const response = await app.inject({
          path: '/checkout/subscription',
          method: 'POST',
          body: {
            priceId: 'price_id',
          },
          headers: {
            authorization: `Bearer ${authToken}`,
          },
        });

        expect(response.statusCode).toBe(400);
      });

      test('When the user token is not present in the body, then an error indicating so is thrown', async () => {
        const mockedUser = getUser();
        const authToken = getValidAuthToken(mockedUser.uuid);

        const response = await app.inject({
          path: '/checkout/subscription',
          method: 'POST',
          body: {
            priceId: 'price_id',
            customerId: mockedUser.customerId,
          },
          headers: {
            authorization: `Bearer ${authToken}`,
          },
        });

        expect(response.statusCode).toBe(400);
      });

      test('When the provided token is invalid or cannot be verified, then an error indicating so is thrown', async () => {
        const mockedUser = getUser();
        const authToken = getValidAuthToken(mockedUser.uuid);
        const invalidUserToken = 'malformed.token.payload';
        const mockedCaptchaToken = 'captcha_token';

        jest.spyOn(verifyRecaptcha, 'verifyRecaptcha').mockResolvedValue(true);

        const response = await app.inject({
          path: '/checkout/subscription',
          method: 'POST',
          body: {
            priceId: 'price_id',
            customerId: mockedUser.customerId,
            token: invalidUserToken,
            captchaToken: mockedCaptchaToken,
          },
          headers: {
            authorization: `Bearer ${authToken}`,
          },
        });

        expect(response.statusCode).toBe(403);
      });

      test('When the provided token contains a customerId that does not match the provided customerId, then an error indicating so is thrown', async () => {
        const mockedUser = getUser();
        const authToken = getValidAuthToken(mockedUser.uuid);
        const userToken = getValidUserToken({ customerId: 'invalid_customer_id' });
        const mockedCaptchaToken = 'captcha_token';

        jest.spyOn(verifyRecaptcha, 'verifyRecaptcha').mockResolvedValue(true);

        const response = await app.inject({
          path: '/checkout/subscription',
          method: 'POST',
          body: {
            priceId: 'price_id',
            customerId: mockedUser.customerId,
            token: userToken,
            currency: 'eur',
            captchaToken: mockedCaptchaToken,
          },
          headers: {
            authorization: `Bearer ${authToken}`,
          },
        });

        expect(response.statusCode).toBe(403);
      });

      test('When the provided captcha does not pass the validation, then an error indicating so is thrown', async () => {
        const mockedUser = getUser();
        const authToken = getValidAuthToken(mockedUser.uuid);
        const userToken = getValidUserToken({ invoiceId: 'invalid_customer_id' });
        const mockedCaptchaToken = 'captcha_token';

        const verifyRecaptchaSpy = jest.spyOn(verifyRecaptcha, 'verifyRecaptcha').mockResolvedValue(false);

        const response = await app.inject({
          path: '/checkout/subscription',
          method: 'POST',
          body: {
            priceId: 'price_id',
            customerId: mockedUser.customerId,
            token: userToken,
            currency: 'eur',
            captchaToken: mockedCaptchaToken,
          },
          headers: {
            authorization: `Bearer ${authToken}`,
          },
        });

        expect(response.statusCode).toBe(403);
        expect(verifyRecaptchaSpy).toHaveBeenCalledWith(mockedCaptchaToken, expect.anything());
      });
    });
  });

  describe('Create an invoice and returns the payment intent', () => {
    beforeEach(() => {
      jest.clearAllMocks();
      jest.spyOn(StripeAdapter.prototype, 'getCustomer').mockResolvedValue(Customer.toDomain(getCustomer()));
      jest.spyOn(PaymentService.prototype, 'getActiveSubscriptions').mockResolvedValue([]);
    });

    test('When the user wants to pay a one time plan, then an invoice is created and the client secret is returned', async () => {
      const mockedUser = getUser();
      const mockedInvoice = getInvoice();
      const mockedPrice = getPriceEntity({
        interval: 'lifetime',
      });
      const authToken = getValidAuthToken(mockedUser.uuid);
      const userToken = getValidUserToken({ customerId: mockedUser.customerId });
      const mockedPaymentIntent: PaymentIntent = {
        id: 'payment_intent_id',
        clientSecret: 'client_secret',
        type: 'fiat',
      } as const;
      const mockedCaptchaToken = 'captcha_token';

      jest.spyOn(StripeAdapter.prototype, 'getPriceById').mockResolvedValue(mockedPrice);
      (fetchUserStorage as jest.Mock).mockResolvedValue({
        canExpand: true,
      });
      jest.spyOn(PaymentService.prototype, 'createInvoice').mockResolvedValue(mockedPaymentIntent);
      jest.spyOn(verifyRecaptcha, 'verifyRecaptcha').mockResolvedValue(true);

      const response = await app.inject({
        path: '/checkout/payment-intent',
        method: 'POST',
        body: {
          customerId: mockedUser.customerId,
          priceId: mockedInvoice.lines.data[0].pricing?.price_details?.price,
          token: userToken,
          currency: 'eur',
          captchaToken: mockedCaptchaToken,
        },
        headers: {
          authorization: `Bearer ${authToken}`,
        },
      });

      const responseBody = response.json();

      expect(response.statusCode).toBe(200);
      expect(responseBody).toStrictEqual(mockedPaymentIntent);
    });

    test('When the buyer comes from a Google Ads click, then the click ID is used to create the invoice', async () => {
      const mockedUser = getUser();
      const mockedPrice = getPriceEntity({ interval: 'lifetime' });

      jest.spyOn(StripeAdapter.prototype, 'getPriceById').mockResolvedValue(mockedPrice);
      (fetchUserStorage as jest.Mock).mockResolvedValue({ canExpand: true });
      const createInvoiceSpy = jest.spyOn(PaymentService.prototype, 'createInvoice').mockResolvedValue({
        id: 'payment_intent_id',
        clientSecret: 'client_secret',
        type: 'fiat',
      });
      jest.spyOn(verifyRecaptcha, 'verifyRecaptcha').mockResolvedValue(true);

      const response = await app.inject({
        path: '/checkout/payment-intent',
        method: 'POST',
        body: {
          customerId: mockedUser.customerId,
          priceId: mockedPrice.id,
          token: getValidUserToken({ customerId: mockedUser.customerId }),
          currency: 'eur',
          captchaToken: 'captcha_token',
          gclid: 'gclid_123',
        },
        headers: {
          authorization: `Bearer ${getValidAuthToken(mockedUser.uuid)}`,
        },
      });

      expect(response.statusCode).toBe(200);
      expect(createInvoiceSpy).toHaveBeenCalledWith(expect.objectContaining({ gclid: 'gclid_123' }));
    });

    describe('When the buyer has no account', () => {
      const payAnonymously = (headers: Record<string, string> = {}) => {
        const mockedUser = getUser();
        const mockedPrice = getPriceEntity({ interval: 'lifetime' });
        const mockedPaymentIntent: PaymentIntent = {
          id: 'payment_intent_id',
          clientSecret: 'client_secret',
          type: 'fiat',
        } as const;

        jest.spyOn(StripeAdapter.prototype, 'getPriceById').mockResolvedValue(mockedPrice);
        jest.spyOn(PaymentService.prototype, 'createInvoice').mockResolvedValue(mockedPaymentIntent);
        jest.spyOn(verifyRecaptcha, 'verifyRecaptcha').mockResolvedValue(true);
        const eligibilitySpy = jest
          .spyOn(PreCreatedUserService.prototype, 'getEligibleForPayment')
          .mockResolvedValue(getPreCreatedUser());

        return {
          mockedPaymentIntent,
          eligibilitySpy,
          response: app.inject({
            path: '/checkout/payment-intent',
            method: 'POST',
            body: {
              customerId: mockedUser.customerId,
              priceId: mockedPrice.id,
              token: getValidUserToken({ customerId: mockedUser.customerId }),
              currency: 'eur',
              captchaToken: 'captcha_token',
            },
            headers,
          }),
        };
      };

      test('When it pays a one time plan, then it is checked as a buyer without account and its storage is not looked up', async () => {
        const { response, mockedPaymentIntent, eligibilitySpy } = payAnonymously();

        const { statusCode, json } = await response;

        expect(statusCode).toBe(200);
        expect(json()).toStrictEqual(mockedPaymentIntent);
        expect(eligibilitySpy).toHaveBeenCalledTimes(1);
        expect(fetchUserStorage).not.toHaveBeenCalled();
      });

      test('When the checkout sends an empty bearer token, then it is treated as a buyer without account instead of being rejected', async () => {
        const { response } = payAnonymously({ authorization: 'Bearer ' });

        expect((await response).statusCode).toBe(200);
      });

      test('When the checkout sends an invalid bearer token, then it is rejected', async () => {
        const { response } = payAnonymously({ authorization: 'Bearer invalid-token' });

        expect((await response).statusCode).toBe(401);
      });
    });

    test('When the user wants to pay a subscription plan creating an invoice, then an error indicating so is thrown', async () => {
      const mockedUser = getUser();
      const mockedPrice = getPriceEntity({
        bytes: 123456789,
        interval: 'year',
      });
      const authToken = getValidAuthToken(mockedUser.uuid);
      const userToken = getValidUserToken({ customerId: mockedUser.customerId });
      jest.spyOn(StripeAdapter.prototype, 'getPriceById').mockResolvedValue(mockedPrice);

      const response = await app.inject({
        path: '/checkout/payment-intent',
        method: 'POST',
        body: {
          customerId: mockedUser.customerId,
          priceId: mockedPrice.id,
          token: userToken,
          currency: AllowedFiatCurrencies['Euro'],
        },
        headers: {
          authorization: `Bearer ${authToken}`,
        },
      });

      expect(response.statusCode).toBe(400);
    });

    test('When the user already has the max storage allowed, then an error indicating so is thrown', async () => {
      const mockedUser = getUser();
      const mockedInvoice = getInvoice();
      const mockedPrice = getPriceEntity({
        bytes: 123456789,
        interval: 'lifetime',
      });
      const authToken = getValidAuthToken(mockedUser.uuid);
      const userToken = getValidUserToken({ customerId: mockedUser.customerId });

      jest.spyOn(StripeAdapter.prototype, 'getPriceById').mockResolvedValue(mockedPrice);
      (fetchUserStorage as jest.Mock).mockResolvedValue({
        canExpand: false,
      });
      const createInvoiceSpy = jest.spyOn(PaymentService.prototype, 'createInvoice');

      const response = await app.inject({
        path: '/checkout/payment-intent',
        method: 'POST',
        body: {
          customerId: mockedUser.customerId,
          priceId: mockedInvoice.lines.data[0].pricing?.price_details?.price,
          token: userToken,
        },
        headers: {
          authorization: `Bearer ${authToken}`,
        },
      });

      expect(response.statusCode).toBe(400);
      expect(createInvoiceSpy).not.toHaveBeenCalled();
    });

    describe('Buying a lifetime during an annual commitment', () => {
      const subscription = ({
        annualCommitment,
        startedDaysAgo,
        cancelAt = null,
      }: {
        annualCommitment: boolean;
        startedDaysAgo: number;
        cancelAt?: number | null;
      }): Stripe.Subscription => {
        const created = getCreatedSubscription({
          status: 'active',
          start_date: dayjs().subtract(startedDaysAgo, 'day').unix(),
          cancel_at: cancelAt,
        });
        const [item] = created.items.data;
        return {
          ...created,
          items: {
            ...created.items,
            data: [
              { ...item, price: { ...item.price, metadata: annualCommitment ? { annualCommitment: 'true' } : {} } },
            ],
          },
        };
      };

      const buyLifetime = (currentSubscriptions: Stripe.Subscription[]) => {
        const buyer = getUser();
        jest.spyOn(PaymentService.prototype, 'getActiveSubscriptions').mockResolvedValue(currentSubscriptions as any);
        jest.spyOn(StripeAdapter.prototype, 'getPriceById').mockResolvedValue(getPriceEntity({ interval: 'lifetime' }));
        (fetchUserStorage as jest.Mock).mockResolvedValue({ canExpand: true });
        const createInvoiceSpy = jest.spyOn(PaymentService.prototype, 'createInvoice').mockResolvedValue({
          id: 'payment_intent_id',
          clientSecret: 'client_secret',
          type: 'fiat',
        });
        jest.spyOn(verifyRecaptcha, 'verifyRecaptcha').mockResolvedValue(true);

        return {
          createInvoiceSpy,
          response: app.inject({
            path: '/checkout/payment-intent',
            method: 'POST',
            body: {
              customerId: buyer.customerId,
              priceId: 'price_lifetime',
              token: getValidUserToken({ customerId: buyer.customerId }),
              currency: 'eur',
              captchaToken: 'captcha_token',
            },
            headers: {
              authorization: `Bearer ${getValidAuthToken(buyer.uuid)}`,
            },
          }),
        };
      };

      test('When a subscriber is past the first month of the annual commitment, then buying a lifetime is rejected as a conflict and nothing is charged', async () => {
        const { response, createInvoiceSpy } = buyLifetime([
          subscription({ annualCommitment: true, startedDaysAgo: 90 }),
        ]);

        expect((await response).statusCode).toBe(409);
        expect(createInvoiceSpy).not.toHaveBeenCalled();
      });

      test('When a subscriber past the first month of the commitment has already scheduled the cancellation, then buying a lifetime is still rejected', async () => {
        const { response, createInvoiceSpy } = buyLifetime([
          subscription({ annualCommitment: true, startedDaysAgo: 90, cancelAt: dayjs().add(9, 'month').unix() }),
        ]);

        expect((await response).statusCode).toBe(409);
        expect(createInvoiceSpy).not.toHaveBeenCalled();
      });

      test('When a subscriber is in the first month of the annual commitment, then the lifetime can be bought', async () => {
        const { response, createInvoiceSpy } = buyLifetime([
          subscription({ annualCommitment: true, startedDaysAgo: 10 }),
        ]);

        expect((await response).statusCode).toBe(200);
        expect(createInvoiceSpy).toHaveBeenCalled();
      });

      test('When a subscriber has no annual commitment, then the lifetime can be bought', async () => {
        const { response, createInvoiceSpy } = buyLifetime([
          subscription({ annualCommitment: false, startedDaysAgo: 90 }),
        ]);

        expect((await response).statusCode).toBe(200);
        expect(createInvoiceSpy).toHaveBeenCalled();
      });

      test('When the buyer has no subscription, then the lifetime can be bought', async () => {
        const { response, createInvoiceSpy } = buyLifetime([]);

        expect((await response).statusCode).toBe(200);
        expect(createInvoiceSpy).toHaveBeenCalled();
      });
    });

    describe('Handling errors', () => {
      test('When the currency is not provided, then an error indicating so is thrown', async () => {
        const mockedUser = getUser();
        const authToken = getValidAuthToken(mockedUser.uuid);

        const response = await app.inject({
          path: '/checkout/payment-intent',
          method: 'POST',
          body: {
            customerId: mockedUser.customerId,
            priceId: 'price_id',
            token: getValidUserToken({ customerId: mockedUser.customerId }),
          },
          headers: {
            authorization: `Bearer ${authToken}`,
          },
        });

        expect(response.statusCode).toBe(400);
      });

      test('When the currency is invalid, then an error indicating so is thrown', async () => {
        const mockedUser = getUser();
        const authToken = getValidAuthToken(mockedUser.uuid);

        const response = await app.inject({
          path: '/checkout/payment-intent',
          method: 'POST',
          body: {
            customerId: mockedUser.customerId,
            priceId: 'price_id',
            token: getValidUserToken({ customerId: mockedUser.customerId }),
            currency: 'gbp',
          },
          headers: {
            authorization: `Bearer ${authToken}`,
          },
        });

        expect(response.statusCode).toBe(400);
      });

      test('When the id of the price is not present in the body, then an error indicating so is thrown', async () => {
        const mockedUser = getUser();
        const authToken = getValidAuthToken(mockedUser.uuid);

        const response = await app.inject({
          path: '/checkout/payment-intent',
          method: 'POST',
          body: {
            customerId: mockedUser.customerId,
          },
          headers: {
            authorization: `Bearer ${authToken}`,
          },
        });

        expect(response.statusCode).toBe(400);
      });

      test('When the id of the customer is not present in the body, then an error indicating so is thrown', async () => {
        const mockedUser = getUser();
        const authToken = getValidAuthToken(mockedUser.uuid);

        const response = await app.inject({
          path: '/checkout/payment-intent',
          method: 'POST',
          body: {
            priceId: 'price_id',
          },
          headers: {
            authorization: `Bearer ${authToken}`,
          },
        });

        expect(response.statusCode).toBe(400);
      });

      test('When the user token is not present in the body, then an error indicating so is thrown', async () => {
        const mockedUser = getUser();
        const authToken = getValidAuthToken(mockedUser.uuid);

        const response = await app.inject({
          path: '/checkout/payment-intent',
          method: 'POST',
          body: {
            priceId: 'price_id',
            customerId: mockedUser.customerId,
          },
          headers: {
            authorization: `Bearer ${authToken}`,
          },
        });

        expect(response.statusCode).toBe(400);
      });

      test('When both the user token and the currency are invalid, then the token is rejected first', async () => {
        const mockedUser = getUser();
        const authToken = getValidAuthToken(mockedUser.uuid);

        jest.spyOn(verifyRecaptcha, 'verifyRecaptcha').mockResolvedValue(true);

        const response = await app.inject({
          path: '/checkout/payment-intent',
          method: 'POST',
          body: {
            priceId: 'price_id',
            customerId: mockedUser.customerId,
            token: 'malformed.token.payload',
            currency: 'not-a-currency',
            captchaToken: 'captcha_token',
          },
          headers: {
            authorization: `Bearer ${authToken}`,
          },
        });

        expect(response.statusCode).toBe(403);
      });

      test('When the provided token is invalid or cannot be verified, then an error indicating so is thrown', async () => {
        const mockedUser = getUser();
        const authToken = getValidAuthToken(mockedUser.uuid);
        const invalidUserToken = 'malformed.token.payload';
        const mockedCaptchaToken = 'captcha_token';

        jest.spyOn(verifyRecaptcha, 'verifyRecaptcha').mockResolvedValue(true);

        const response = await app.inject({
          path: '/checkout/payment-intent',
          method: 'POST',
          body: {
            priceId: 'price_id',
            customerId: mockedUser.customerId,
            token: invalidUserToken,
            currency: 'eur',
            captchaToken: mockedCaptchaToken,
          },
          headers: {
            authorization: `Bearer ${authToken}`,
          },
        });

        expect(response.statusCode).toBe(403);
      });

      test('When the provided token contains a customerId that does not match the provided customerId, then an error indicating so is thrown', async () => {
        const mockedUser = getUser();
        const authToken = getValidAuthToken(mockedUser.uuid);
        const userToken = getValidUserToken({ invoiceId: 'invalid_customer_id' });
        const mockedCaptchaToken = 'captcha_token';

        jest.spyOn(verifyRecaptcha, 'verifyRecaptcha').mockResolvedValue(true);

        const response = await app.inject({
          path: '/checkout/payment-intent',
          method: 'POST',
          body: {
            priceId: 'price_id',
            customerId: mockedUser.customerId,
            token: userToken,
            currency: 'eur',
            captchaToken: mockedCaptchaToken,
          },
          headers: {
            authorization: `Bearer ${authToken}`,
          },
        });

        expect(response.statusCode).toBe(403);
      });

      test('When the provided captcha does not pass the validation, then an error indicating so is thrown', async () => {
        const mockedUser = getUser();
        const authToken = getValidAuthToken(mockedUser.uuid);
        const userToken = getValidUserToken({ invoiceId: 'invalid_customer_id' });
        const mockedCaptchaToken = 'captcha_token';

        const verifyRecaptchaSpy = jest.spyOn(verifyRecaptcha, 'verifyRecaptcha').mockResolvedValue(false);

        const response = await app.inject({
          path: '/checkout/payment-intent',
          method: 'POST',
          body: {
            priceId: 'price_id',
            customerId: mockedUser.customerId,
            token: userToken,
            currency: 'eur',
            captchaToken: mockedCaptchaToken,
          },
          headers: {
            authorization: `Bearer ${authToken}`,
          },
        });

        expect(response.statusCode).toBe(403);
        expect(verifyRecaptchaSpy).toHaveBeenCalledWith(mockedCaptchaToken, expect.anything());
      });
    });
  });

  describe('Get Price by its ID', () => {
    const spanishLocation = { country: 'ES', postalCode: '28001' };
    const spanishVatFor = (amount: number) => {
      const tax = Math.round(amount * 0.21);
      return { tax_amount_exclusive: tax, amount_total: amount + tax };
    };

    test('When the user wants to get a price by its ID, then the price is returned with its taxes', async () => {
      const mockedPrice = getPriceEntity({
        bytes: 123456789,
        interval: 'year',
      });
      const taxes = spanishVatFor(mockedPrice.amount);

      jest.spyOn(StripeAdapter.prototype, 'getPriceById').mockResolvedValue(mockedPrice);

      const response = await app.inject({
        path: '/checkout/price-by-id',
        query: { priceId: mockedPrice.id, ...spanishLocation },
        method: 'GET',
      });

      const responseBody = response.json();

      expect(response.statusCode).toBe(200);
      expect(responseBody).toStrictEqual({
        price: { ...mockedPrice.toJSON(), tierId: null, planName: null },
        taxes: {
          tax: taxes.tax_amount_exclusive,
          decimalTax: taxes.tax_amount_exclusive / 100,
          amountWithTax: taxes.amount_total,
          decimalAmountWithTax: taxes.amount_total / 100,
        },
      });
    });

    test('When a visitor located in an EU country checks a price, then the price includes that country VAT', async () => {
      const mockedPrice = getPriceEntity({ bytes: 123456789, interval: 'year', amount: 10000, decimalAmount: 100 });
      jest.spyOn(StripeAdapter.prototype, 'getPriceById').mockResolvedValue(mockedPrice);

      const response = await app.inject({
        path: '/checkout/price-by-id',
        query: { priceId: mockedPrice.id, postalCode: '10115', country: 'DE' },
        method: 'GET',
      });

      expect(response.statusCode).toBe(200);
      expect(response.json().taxes).toStrictEqual({
        tax: 1900,
        decimalTax: 19,
        amountWithTax: 11900,
        decimalAmountWithTax: 119,
      });
    });

    describe('Handling promo codes', () => {
      test('When the user provides a promo code with amount off, then the price is returned with the discount applied', async () => {
        const mockedPrice = getPriceEntity({
          bytes: 123456789,
          interval: 'year',
        });
        const promoCode = {
          promoCodeName: 'promo_code_name',
          amountOff: 100,
          percentOff: null,
          codeId: 'promo_code_id',
        };
        const discountedAmount = mockedPrice.amount - promoCode.amountOff;
        const taxes = spanishVatFor(discountedAmount);

        jest.spyOn(StripeAdapter.prototype, 'getPriceById').mockResolvedValue(mockedPrice);
        jest.spyOn(PaymentService.prototype, 'getPromoCodeByName').mockResolvedValue(promoCode);

        const response = await app.inject({
          path: '/checkout/price-by-id',
          query: {
            priceId: mockedPrice.id,
            promoCodeName: promoCode.promoCodeName,
            ...spanishLocation,
          },
          method: 'GET',
        });

        const responseBody = response.json();

        expect(response.statusCode).toBe(200);
        expect(responseBody).toStrictEqual({
          price: { ...mockedPrice.toJSON(), tierId: null, planName: null },
          taxes: {
            tax: taxes.tax_amount_exclusive,
            decimalTax: taxes.tax_amount_exclusive / 100,
            amountWithTax: taxes.amount_total,
            decimalAmountWithTax: taxes.amount_total / 100,
          },
        });
      });

      test('When the user provides a promo code with percent off, then the price is returned with the discount applied', async () => {
        const mockedPrice = getPriceEntity({
          bytes: 123456789,
          interval: 'year',
        });
        const promoCode = {
          promoCodeName: 'promo_code_name',
          amountOff: null,
          percentOff: 20,
          codeId: 'promo_code_id',
        };
        const discount = Math.round(mockedPrice.amount * (promoCode.percentOff / 100));
        const discountedAmount = mockedPrice.amount - discount;
        const taxes = spanishVatFor(discountedAmount);

        jest.spyOn(StripeAdapter.prototype, 'getPriceById').mockResolvedValue(mockedPrice);
        jest.spyOn(PaymentService.prototype, 'getPromoCodeByName').mockResolvedValue(promoCode);

        const response = await app.inject({
          path: '/checkout/price-by-id',
          query: {
            priceId: mockedPrice.id,
            promoCodeName: promoCode.promoCodeName,
            ...spanishLocation,
          },
          method: 'GET',
        });

        const responseBody = response.json();

        expect(response.statusCode).toBe(200);
        expect(responseBody).toStrictEqual({
          price: { ...mockedPrice.toJSON(), tierId: null, planName: null },
          taxes: {
            tax: taxes.tax_amount_exclusive,
            decimalTax: taxes.tax_amount_exclusive / 100,
            amountWithTax: taxes.amount_total,
            decimalAmountWithTax: taxes.amount_total / 100,
          },
        });
      });

      test('When the percent off leaves a fraction of a cent, then the discount is rounded to the nearest cent like Stripe does', async () => {
        const mockedPrice = getPriceEntity({ amount: 99, decimalAmount: 0.99, currency: 'eur' });
        const taxes = spanishVatFor(66);
        jest.spyOn(StripeAdapter.prototype, 'getPriceById').mockResolvedValue(mockedPrice);
        jest.spyOn(PaymentService.prototype, 'getPromoCodeByName').mockResolvedValue({
          promoCodeName: 'PERCENT33',
          amountOff: null,
          percentOff: 33,
          codeId: 'promo_code_id',
        });

        const response = await app.inject({
          path: '/checkout/price-by-id',
          query: { priceId: mockedPrice.id, promoCodeName: 'PERCENT33', ...spanishLocation },
          method: 'GET',
        });

        expect(response.statusCode).toBe(200);
        expect(response.json().taxes.amountWithTax).toBe(taxes.amount_total);
      });

      test('When the amount off has no amount for the currency of the price, then the promo code is rejected as Stripe would', async () => {
        const mockedPrice = getPriceEntity({ currency: 'usd' });
        const promoCode = getPromoCode();
        jest.spyOn(StripeAdapter.prototype, 'getPriceById').mockResolvedValue(mockedPrice);
        jest.spyOn(PaymentService.prototype, 'getPromoCode').mockResolvedValue({
          ...promoCode,
          promotion: {
            type: 'coupon',
            coupon: {
              ...(promoCode.promotion.coupon as Stripe.Coupon),
              applies_to: undefined,
              percent_off: null,
              amount_off: 500,
              currency: 'eur',
            },
          },
        });

        const response = await app.inject({
          path: '/checkout/price-by-id',
          query: { priceId: mockedPrice.id, promoCodeName: promoCode.code, ...spanishLocation },
          method: 'GET',
        });

        expect(response.statusCode).toBe(400);
      });

      test('When the user provides a promo code with a discount that is more than the product price, then the price should be 0 instead of a negative price', async () => {
        const mockedPrice = getPriceEntity({
          bytes: 123456789,
          interval: 'year',
          amount: 14000,
          decimalAmount: 140,
        });
        const promoCode = {
          promoCodeName: 'promo_code_name',
          amountOff: 15000,
          percentOff: null,
          codeId: 'promo_code_id',
        };

        const discountedAmount = 0;
        const taxes = spanishVatFor(discountedAmount);

        jest.spyOn(StripeAdapter.prototype, 'getPriceById').mockResolvedValue(mockedPrice);
        jest.spyOn(PaymentService.prototype, 'getPromoCodeByName').mockResolvedValue(promoCode);

        const response = await app.inject({
          path: '/checkout/price-by-id',
          query: {
            priceId: mockedPrice.id,
            promoCodeName: promoCode.promoCodeName,
            ...spanishLocation,
          },
          method: 'GET',
        });

        const responseBody = response.json();

        expect(response.statusCode).toBe(200);
        expect(responseBody).toStrictEqual({
          price: { ...mockedPrice.toJSON(), tierId: null, planName: null },
          taxes: {
            tax: taxes.tax_amount_exclusive,
            decimalTax: taxes.tax_amount_exclusive / 100,
            amountWithTax: taxes.amount_total,
            decimalAmountWithTax: taxes.amount_total / 100,
          },
        });
      });
    });

    test('When the price grants a plan, then it is returned with its tier and plan name', async () => {
      const premiumPrice = getPriceEntity({ interval: 'year', tierId: 'tier_premium', planName: 'premium' });
      jest.spyOn(PaymentService.prototype, 'getPrice').mockResolvedValue(premiumPrice);

      const response = await app.inject({
        path: '/checkout/price-by-id',
        query: { priceId: premiumPrice.id },
        method: 'GET',
      });

      expect(response.statusCode).toBe(200);
      expect(response.json().price).toMatchObject({ tierId: 'tier_premium', planName: 'premium' });
    });

    describe('Handling errors', () => {
      test('When the priceId is not present in the query, then an error indicating so is thrown', async () => {
        const response = await app.inject({
          path: '/checkout/price-by-id',
          method: 'GET',
        });

        expect(response.statusCode).toBe(400);
      });
    });

    describe('User address, country and postal code are not provided', () => {
      test('When any of user location params are provided, then the price is returned with taxes to 0', async () => {
        const mockedPrice = getPriceEntity({
          bytes: 123456789,
          interval: 'year',
        });
        jest.spyOn(StripeAdapter.prototype, 'getPriceById').mockResolvedValue(mockedPrice);

        const response = await app.inject({
          path: '/checkout/price-by-id',
          method: 'GET',
          query: {
            priceId: mockedPrice.id,
          },
        });

        const responseBody = response.json();

        expect(response.statusCode).toBe(200);
        expect(responseBody).toStrictEqual({
          price: { ...mockedPrice.toJSON(), tierId: null, planName: null },
          taxes: {
            tax: 0,
            decimalTax: 0,
            amountWithTax: mockedPrice.amount,
            decimalAmountWithTax: mockedPrice.amount / 100,
          },
        });
      });
    });
  });
});
