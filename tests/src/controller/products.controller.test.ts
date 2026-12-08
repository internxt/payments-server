import { FastifyInstance } from 'fastify';
import { closeServerAndDatabase, initializeServerAndDatabase } from '../utils/initializeServer';
import { getUser, getValidAuthToken, newTier } from '../fixtures';
import { UsersService } from '../../../src/services/users.service';
import { TiersService } from '../../../src/services/tiers.service';
import { ProductsService } from '../../../src/services/products.service';
import { Service } from '../../../src/core/users/Tier';
import Logger from '../../../src/Logger';
import CacheService from '../../../src/services/cache.service';
import { NotFoundError } from '../../../src/errors/Errors';
import { UserType } from '../../../src/core/users/User';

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
      expect(response.json()).toStrictEqual(JSON.parse(JSON.stringify([price])));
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
  });
});
