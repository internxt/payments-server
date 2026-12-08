import { FastifyInstance } from 'fastify';
import { closeServerAndDatabase, initializeServerAndDatabase } from '../utils/initializeServer';
import { getUser, getValidAuthToken, newTier } from '../fixtures';
import { UsersService } from '../../../src/services/users.service';
import { TiersService } from '../../../src/services/tiers.service';
import { ProductsService } from '../../../src/services/products.service';
import { Service } from '../../../src/core/users/Tier';
import Logger from '../../../src/Logger';
import CacheService from '../../../src/services/cache.service';
import { BadRequestError, NotFoundError } from '../../../src/errors/Errors';
import { UserType } from '../../../src/core/users/User';
import { PaymentService } from '../../../src/services/payment.service';
import { StripeAdapter } from '../../../src/infrastructure/adapters/stripe.adapter';

let app: FastifyInstance;

beforeAll(async () => {
  app = await initializeServerAndDatabase();
});

beforeEach(() => {
  jest.clearAllMocks();
});

afterAll(async () => {
  await closeServerAndDatabase();
});

describe('Testing products endpoints', () => {
  describe('Fetching products available for user', () => {
    test('When the user is not found, then an error indicating so is thrown', async () => {
      const mockedUser = getUser();
      const mockedTier = newTier({
        id: 'free',
        label: 'free',
        productId: 'free',
        featuresPerService: {
          antivirus: {
            enabled: false,
          },
          backups: {
            enabled: false,
          },
        } as any,
      });
      const mockedUserToken = getValidAuthToken(mockedUser.uuid);
      jest.spyOn(ProductsService.prototype, 'getApplicableTierForUser').mockResolvedValueOnce(mockedTier);

      const response = await app.inject({
        path: '/products',
        method: 'GET',
        headers: {
          Authorization: `Bearer ${mockedUserToken}`,
        },
      });

      const responseBody = response.json();

      expect(response.statusCode).toBe(200);
      expect(responseBody).toStrictEqual({
        featuresPerService: {
          antivirus: false,
          backups: false,
        },
      });
    });

    test('When an unexpected error occurs, then an error indicating so is thrown', async () => {
      const mockedUser = getUser();
      const mockedUserToken = getValidAuthToken(mockedUser.uuid);
      const unexpectedError = new Error('Unexpected error');
      jest.spyOn(ProductsService.prototype, 'getApplicableTierForUser').mockRejectedValueOnce(unexpectedError);
      const loggerErrorSpy = jest.spyOn(Logger, 'error');

      const response = await app.inject({
        path: '/products',
        method: 'GET',
        headers: {
          Authorization: `Bearer ${mockedUserToken}`,
        },
      });

      const responseBody = response.json();

      expect(response.statusCode).toBe(500);
      expect(responseBody).toStrictEqual({
        message: 'Internal Server Error',
      });
      expect(loggerErrorSpy).toHaveBeenCalledWith(
        `[PRODUCTS/GET]: Error ${unexpectedError.message} for user ${mockedUser.uuid}`,
      );
    });

    test('When the user has a tier, then the tier products are returned', async () => {
      const mockedUser = getUser();
      const mockedTier = newTier();
      const mockedUserToken = getValidAuthToken(mockedUser.uuid);
      jest.spyOn(UsersService.prototype, 'findUserByUuid').mockResolvedValue(mockedUser);
      jest.spyOn(ProductsService.prototype, 'getApplicableTierForUser').mockResolvedValueOnce(mockedTier);
      const mockedApiResponse = {
        featuresPerService: {
          antivirus: mockedTier.featuresPerService[Service.Antivirus].enabled,
          backups: mockedTier.featuresPerService[Service.Backups].enabled,
        },
      };

      const response = await app.inject({
        path: '/products',
        method: 'GET',
        headers: {
          Authorization: `Bearer ${mockedUserToken}`,
        },
      });

      const responseBody = response.json();

      expect(response.statusCode).toBe(200);
      expect(responseBody).toStrictEqual(mockedApiResponse);
    });
  });

  describe('Fetching tier for user', () => {
    test('When an unexpected error occurs, then an error indicating so is thrown', async () => {
      const mockedUser = getUser();
      const mockedUserToken = getValidAuthToken(mockedUser.uuid);
      jest.spyOn(UsersService.prototype, 'findUserByUuid').mockRejectedValue(new Error('Unexpected error'));

      const response = await app.inject({
        path: '/products/tier',
        method: 'GET',
        headers: { Authorization: `Bearer ${mockedUserToken}` },
      });

      expect(response.statusCode).toBe(500);
    });

    test('When the user has no tiers, then the free tier is returned successfully', async () => {
      const mockedUser = getUser();
      const mockedFreeTier = newTier({
        id: 'free',
        label: 'free',
        productId: 'free',
      });
      const mockedUserToken = getValidAuthToken(mockedUser.uuid);
      jest.spyOn(UsersService.prototype, 'findUserByUuid').mockResolvedValue(mockedUser);
      jest.spyOn(TiersService.prototype, 'getTiersProductsByUserId').mockResolvedValue([]);
      jest.spyOn(TiersService.prototype, 'getTierProductsByProductsId').mockResolvedValue(mockedFreeTier);

      const response = await app.inject({
        path: '/products/tier',
        method: 'GET',
        headers: { Authorization: `Bearer ${mockedUserToken}` },
      });

      const responseBody = response.json();

      expect(response.statusCode).toBe(200);
      expect(responseBody).toStrictEqual(mockedFreeTier);
    });

    test('When the user has a valid subscription, then the best tier is returned successfully', async () => {
      const mockedUser = getUser();
      const mockedUserToken = getValidAuthToken(mockedUser.uuid);
      const mockedTier = newTier();
      jest.spyOn(UsersService.prototype, 'findUserByUuid').mockResolvedValue(mockedUser);
      jest.spyOn(TiersService.prototype, 'getTiersProductsByUserId').mockResolvedValue([mockedTier]);

      const response = await app.inject({
        path: '/products/tier',
        method: 'GET',
        headers: { Authorization: `Bearer ${mockedUserToken}` },
      });

      const responseBody = response.json();

      expect(response.statusCode).toBe(200);
      expect(responseBody).toStrictEqual(mockedTier);
    });

    test('When the user has workspace access, then the business tier is returned successfully', async () => {
      const mockedUser = getUser();
      const mockedUserToken = getValidAuthToken(mockedUser.uuid, {
        owners: [mockedUser.uuid],
      });
      const mockedTier = newTier();
      mockedTier.featuresPerService.drive.workspaces.enabled = true;

      jest.spyOn(UsersService.prototype, 'findUserByUuid').mockResolvedValue(mockedUser);
      jest.spyOn(TiersService.prototype, 'getTiersProductsByUserId').mockResolvedValue([mockedTier]);

      const response = await app.inject({
        path: '/products/tier',
        method: 'GET',
        headers: { Authorization: `Bearer ${mockedUserToken}` },
      });

      const responseBody = response.json();

      expect(response.statusCode).toBe(200);
      expect(responseBody).toStrictEqual(mockedTier);
    });

    test('When the user has a cached tier, then the cached tier is returned', async () => {
      const mockedUser = getUser();
      const mockedUserToken = getValidAuthToken(mockedUser.uuid);
      const mockedTier = newTier();

      const cachedTierSPy = jest.spyOn(CacheService.prototype, 'getUserTier').mockResolvedValue(mockedTier);
      const getTierUserSpy = jest.spyOn(ProductsService.prototype, 'getApplicableTierForUser');

      const response = await app.inject({
        path: '/products/tier',
        method: 'GET',
        headers: { Authorization: `Bearer ${mockedUserToken}` },
      });

      const responseBody = response.json();

      expect(response.statusCode).toBe(200);
      expect(responseBody).toStrictEqual(mockedTier);
      expect(cachedTierSPy).toHaveBeenCalledWith(mockedUser.uuid);
      expect(getTierUserSpy).not.toHaveBeenCalled();
    });
  });

  describe('Fetching the products shown to customers', () => {
    const essentialPrice = {
      id: 'price_essential_monthly',
      productId: 'prod_essential',
      planName: 'essential',
      type: 'recurring' as const,
      bytes: 1099511627776,
      interval: 'month' as const,
      intervalCount: 1,
      commitmentPlan: true,
      amount: 9.99,
      currency: 'eur',
      minimumSeats: undefined,
      maximumSeats: undefined,
    };

    beforeEach(() => {
      jest.spyOn(CacheService.prototype, 'getAvailableProducts').mockResolvedValue(null);
      jest.spyOn(CacheService.prototype, 'setAvailableProducts').mockResolvedValue(undefined);
    });

    test('When the products are cached, then they are returned without fetching them again', async () => {
      const products = [{ id: 'prod_essential', name: 'Essential', prices: [essentialPrice] }];
      jest.spyOn(CacheService.prototype, 'getAvailableProducts').mockResolvedValue(products);
      const getProductsSpy = jest.spyOn(ProductsService.prototype, 'getAvailableProducts');

      const response = await app.inject({ path: '/products/available?type=individual&currency=usd', method: 'GET' });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toStrictEqual(JSON.parse(JSON.stringify(products)));
      expect(CacheService.prototype.getAvailableProducts).toHaveBeenCalledWith(UserType.Individual, 'usd');
      expect(getProductsSpy).not.toHaveBeenCalled();
    });

    test('When the products are not cached, then they are cached for their type and currency', async () => {
      const products = [{ id: 'prod_essential', name: 'Essential', prices: [essentialPrice] }];
      jest.spyOn(ProductsService.prototype, 'getAvailableProducts').mockResolvedValueOnce(products);

      const response = await app.inject({ path: '/products/available?type=individual&currency=usd', method: 'GET' });

      expect(response.statusCode).toBe(200);
      expect(CacheService.prototype.setAvailableProducts).toHaveBeenCalledWith(UserType.Individual, 'usd', products);
    });

    test('When no products are found, then nothing is cached', async () => {
      jest.spyOn(ProductsService.prototype, 'getAvailableProducts').mockResolvedValueOnce([]);

      const response = await app.inject({ path: '/products/available', method: 'GET' });

      expect(response.statusCode).toBe(200);
      expect(CacheService.prototype.setAvailableProducts).not.toHaveBeenCalled();
    });

    test('When the products are requested without a session, then each one is returned with its prices', async () => {
      const products = [{ id: 'prod_essential', name: 'Essential', prices: [essentialPrice] }];
      const getProductsSpy = jest
        .spyOn(ProductsService.prototype, 'getAvailableProducts')
        .mockResolvedValueOnce(products);

      const response = await app.inject({ path: '/products/available', method: 'GET' });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toStrictEqual([
        {
          id: 'prod_essential',
          name: 'Essential',
          prices: [
            {
              id: 'price_essential_monthly',
              productId: 'prod_essential',
              planName: 'essential',
              type: 'recurring',
              bytes: 1099511627776,
              interval: 'month',
              intervalCount: 1,
              commitmentPlan: true,
              amount: 9.99,
              currency: 'eur',
            },
          ],
        },
      ]);
      expect(getProductsSpy).toHaveBeenCalledWith(undefined, undefined);
    });

    test('When the products of a user type are requested in a currency, then that type and currency are used', async () => {
      const getProductsSpy = jest.spyOn(ProductsService.prototype, 'getAvailableProducts').mockResolvedValueOnce([]);

      const response = await app.inject({ path: '/products/available?type=individual&currency=brl', method: 'GET' });

      expect(response.statusCode).toBe(200);
      expect(getProductsSpy).toHaveBeenCalledWith(UserType.Individual, 'brl');
    });

    test('When the user type is not valid, then an error indicating so is returned', async () => {
      const getProductsSpy = jest.spyOn(ProductsService.prototype, 'getAvailableProducts');

      const response = await app.inject({ path: '/products/available?type=unknown', method: 'GET' });

      expect(response.statusCode).toBe(400);
      expect(getProductsSpy).not.toHaveBeenCalled();
    });

    test('When the currency is not supported, then an error indicating so is returned', async () => {
      const getProductsSpy = jest.spyOn(ProductsService.prototype, 'getAvailableProducts');

      const response = await app.inject({ path: '/products/available?currency=gbp', method: 'GET' });

      expect(response.statusCode).toBe(400);
      expect(getProductsSpy).not.toHaveBeenCalled();
    });
  });

  describe('Fetching the prices of a product', () => {
    const price = {
      id: 'price_premium_monthly',
      productId: 'prod_premium',
      planName: 'premium',
      type: 'recurring' as const,
      bytes: 2199023255552,
      interval: 'month' as const,
      intervalCount: 1,
      commitmentPlan: true,
      amount: 21.99,
      currency: 'usd',
      minimumSeats: undefined,
      maximumSeats: undefined,
    };

    beforeEach(() => {
      jest.spyOn(CacheService.prototype, 'getProductPrices').mockResolvedValue(null);
      jest.spyOn(CacheService.prototype, 'setProductPrices').mockResolvedValue(undefined);
    });

    test('When the prices are cached, then they are returned without fetching them again', async () => {
      jest.spyOn(CacheService.prototype, 'getProductPrices').mockResolvedValue([price]);
      const getPricesSpy = jest.spyOn(ProductsService.prototype, 'getPricesByProductId');

      const response = await app.inject({ path: '/products/prod_premium/prices?currency=usd', method: 'GET' });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toStrictEqual(
        JSON.parse(JSON.stringify([{ ...price, tax: 0, amountWithTax: price.amount }])),
      );
      expect(CacheService.prototype.getProductPrices).toHaveBeenCalledWith('prod_premium', 'usd');
      expect(getPricesSpy).not.toHaveBeenCalled();
    });

    test('When the prices are not cached, then they are cached for their currency', async () => {
      jest.spyOn(ProductsService.prototype, 'getPricesByProductId').mockResolvedValueOnce([price]);

      const response = await app.inject({ path: '/products/prod_premium/prices?currency=usd', method: 'GET' });

      expect(response.statusCode).toBe(200);
      expect(CacheService.prototype.setProductPrices).toHaveBeenCalledWith('prod_premium', 'usd', [price]);
    });

    test('When the prices are requested without a session, then they are returned in the requested currency', async () => {
      const getPricesSpy = jest.spyOn(ProductsService.prototype, 'getPricesByProductId').mockResolvedValueOnce([price]);

      const response = await app.inject({ path: '/products/prod_premium/prices?currency=usd', method: 'GET' });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toStrictEqual([
        {
          id: price.id,
          productId: price.productId,
          planName: price.planName,
          type: price.type,
          bytes: price.bytes,
          interval: price.interval,
          intervalCount: price.intervalCount,
          commitmentPlan: price.commitmentPlan,
          amount: price.amount,
          currency: price.currency,
          tax: 0,
          amountWithTax: price.amount,
        },
      ]);
      expect(getPricesSpy).toHaveBeenCalledWith('prod_premium', 'usd');
    });

    test('When the product id is not a Stripe product id, then an error indicating so is returned', async () => {
      const getPricesSpy = jest.spyOn(ProductsService.prototype, 'getPricesByProductId');

      const response = await app.inject({ path: '/products/premium/prices', method: 'GET' });

      expect(response.statusCode).toBe(400);
      expect(getPricesSpy).not.toHaveBeenCalled();
    });

    test('When the currency is not supported, then an error indicating so is returned', async () => {
      const getPricesSpy = jest.spyOn(ProductsService.prototype, 'getPricesByProductId');

      const response = await app.inject({ path: '/products/prod_premium/prices?currency=gbp', method: 'GET' });

      expect(response.statusCode).toBe(400);
      expect(getPricesSpy).not.toHaveBeenCalled();
    });

    test('When the product has no prices, then an error indicating so is returned', async () => {
      jest
        .spyOn(ProductsService.prototype, 'getPricesByProductId')
        .mockRejectedValueOnce(new NotFoundError('No prices found for product prod_unknown'));

      const response = await app.inject({ path: '/products/prod_unknown/prices', method: 'GET' });

      expect(response.statusCode).toBe(404);
      expect(CacheService.prototype.setProductPrices).not.toHaveBeenCalled();
    });

    describe('Final price with taxes and promo code', () => {
      const yearlyPrice = {
        ...price,
        id: 'price_premium_yearly',
        interval: 'year' as const,
        amount: 100,
        currency: 'eur',
      };
      const monthlyPrice = { ...price, amount: 10, currency: 'eur' };

      beforeEach(() => {
        jest.spyOn(StripeAdapter.prototype, 'shouldCalculateTax').mockImplementation((country) => country === 'ES');
        jest.spyOn(ProductsService.prototype, 'getPricesByProductId').mockResolvedValue([monthlyPrice, yearlyPrice]);
      });

      test('When the visitor is in a country with taxes, then every price includes that country VAT', async () => {
        const response = await app.inject({
          path: '/products/prod_premium/prices?currency=eur&country=ES',
          method: 'GET',
        });

        expect(response.statusCode).toBe(200);
        expect(response.json().map(({ id, tax, amountWithTax }: any) => ({ id, tax, amountWithTax }))).toStrictEqual([
          { id: monthlyPrice.id, tax: 2.1, amountWithTax: 12.1 },
          { id: yearlyPrice.id, tax: 21, amountWithTax: 121 },
        ]);
      });

      test('When the visitor is in a Spanish territory without VAT, then the prices have no tax', async () => {
        const response = await app.inject({
          path: '/products/prod_premium/prices?currency=eur&country=ES&postalCode=35001',
          method: 'GET',
        });

        expect(response.statusCode).toBe(200);
        expect(response.json().map(({ tax, amountWithTax }: any) => ({ tax, amountWithTax }))).toStrictEqual([
          { tax: 0, amountWithTax: 10 },
          { tax: 0, amountWithTax: 100 },
        ]);
      });

      test('When the visitor is in a country without taxes, then every price is the same with and without taxes', async () => {
        const response = await app.inject({
          path: '/products/prod_premium/prices?currency=eur&country=US',
          method: 'GET',
        });

        expect(response.statusCode).toBe(200);
        expect(response.json().map(({ tax, amountWithTax }: any) => ({ tax, amountWithTax }))).toStrictEqual([
          { tax: 0, amountWithTax: 10 },
          { tax: 0, amountWithTax: 100 },
        ]);
      });

      test('When a promo code with percent off is given, then the discount is applied to every price before the taxes', async () => {
        const getPromoCodeSpy = jest.spyOn(PaymentService.prototype, 'getPromoCodeByName').mockResolvedValue({
          promoCodeName: 'SUMMER20',
          codeId: 'promo_id',
          amountOff: null,
          percentOff: 20,
        });

        const response = await app.inject({
          path: '/products/prod_premium/prices?currency=eur&country=ES&promoCodeName=SUMMER20',
          method: 'GET',
        });

        expect(response.statusCode).toBe(200);
        expect(response.json().map(({ tax, amountWithTax }: any) => ({ tax, amountWithTax }))).toStrictEqual([
          { tax: 1.68, amountWithTax: 9.68 },
          { tax: 16.8, amountWithTax: 96.8 },
        ]);
        expect(getPromoCodeSpy).toHaveBeenCalledTimes(1);
        expect(getPromoCodeSpy).toHaveBeenCalledWith('prod_premium', 'SUMMER20');
      });

      test('When a promo code with amount off is given, then that amount is taken off every price', async () => {
        jest.spyOn(PaymentService.prototype, 'getPromoCodeByName').mockResolvedValue({
          promoCodeName: 'MINUS15',
          codeId: 'promo_id',
          amountOff: 1500,
          percentOff: null,
        });

        const response = await app.inject({
          path: '/products/prod_premium/prices?currency=eur&country=US&promoCodeName=MINUS15',
          method: 'GET',
        });

        expect(response.statusCode).toBe(200);
        expect(response.json().map(({ amountWithTax }: any) => amountWithTax)).toStrictEqual([0, 85]);
      });

      test('When the promo code is not valid for the product, then an error indicating so is returned', async () => {
        jest
          .spyOn(PaymentService.prototype, 'getPromoCodeByName')
          .mockRejectedValue(new BadRequestError('Promo code WRONG is not valid'));

        const response = await app.inject({
          path: '/products/prod_premium/prices?currency=eur&promoCodeName=WRONG',
          method: 'GET',
        });

        expect(response.statusCode).toBe(400);
      });

      test('When the final prices are calculated, then only the prices without taxes are cached', async () => {
        await app.inject({ path: '/products/prod_premium/prices?currency=eur&country=ES', method: 'GET' });

        expect(CacheService.prototype.setProductPrices).toHaveBeenCalledWith('prod_premium', 'eur', [
          monthlyPrice,
          yearlyPrice,
        ]);
      });
    });
  });
});
