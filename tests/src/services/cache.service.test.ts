import { loadConfig } from '../../../src/config';
import { UserType } from '../../../src/core/users/User';
import Logger from '../../../src/Logger';
import CacheService from '../../../src/services/cache.service';
import { getSubscription, getUser, newTier } from '../fixtures';

const config = loadConfig();

let cacheService: CacheService;

jest.mock('ioredis', () => require('ioredis-mock'));

describe('Cache Service', () => {
  beforeEach(() => {
    cacheService = new CacheService(config);
  });

  describe('Initializing Cache', () => {
    test('When instantiating the service successfully, then the Redis connection is established', async () => {
      const newCacheService = new CacheService(config);

      await expect(newCacheService.ping()).resolves.not.toThrow();
    });

    test('When an error occurs, then it is logged', async () => {
      const loggerSpy = jest.spyOn(Logger, 'error');
      const newCacheService = new CacheService(config);

      const error = new Error('Connection failed');
      (newCacheService as any).redis.emit('error', error);

      expect(loggerSpy).toHaveBeenCalledWith(`[CACHE SERVICE]: Redis error: ${error.message}`);

      loggerSpy.mockRestore();
    });
  });

  describe('Closing the connection', () => {
    test('When the connection is closed, then Redis is asked to quit', async () => {
      const newCacheService = new CacheService(config);
      const redis = (newCacheService as any).redis;
      const quit = jest.spyOn(redis, 'quit');

      await newCacheService.close();

      expect(quit).toHaveBeenCalled();
    });

    test('When Redis cannot quit, then the connection is dropped without reconnecting and no error is thrown', async () => {
      const newCacheService = new CacheService(config);
      const redis = (newCacheService as any).redis;
      jest.spyOn(redis, 'quit').mockRejectedValue(new Error("Stream isn't writeable"));
      const disconnect = jest.spyOn(redis, 'disconnect');

      await expect(newCacheService.close()).resolves.toBeUndefined();
      expect(disconnect).toHaveBeenCalledWith(false);
    });
  });

  describe('Retry Strategy', () => {
    test('When reconnection attempts are less than 10, then it returns increasing delays', () => {
      const newCacheService = new CacheService(config);
      const retryStrategy = (newCacheService as any).redis.options.retryStrategy;

      expect(retryStrategy(1)).toBe(500);
      expect(retryStrategy(2)).toBe(1000);
      expect(retryStrategy(5)).toBe(2500);
      expect(retryStrategy(10)).toBe(5000);
    });

    test('When reconnection attempts exceed 10, then it gives up', () => {
      const newCacheService = new CacheService(config);
      const retryStrategy = (newCacheService as any).redis.options.retryStrategy;

      const result = retryStrategy(11);

      expect(result).toBeUndefined();
    });
  });

  describe('Safe await error handling', () => {
    test('When a Redis operation fails, then the error is logged and null is returned', async () => {
      const loggerSpy = jest.spyOn(Logger, 'error');
      const newCacheService = new CacheService(config);
      const redisError = new Error('Redis operation failed');

      jest.spyOn((newCacheService as any).redis, 'get').mockRejectedValueOnce(redisError);

      const result = await newCacheService.getSubscription('customer-123');

      expect(loggerSpy).toHaveBeenCalledWith(
        expect.stringContaining('[CACHE SERVICE]: There was an error while accessing the cache.'),
      );
      expect(result).toBeNull();

      loggerSpy.mockRestore();
    });
  });

  describe('User subscription', () => {
    const mockedUserWithSubscription = getUser();
    const mockedSubscription = getSubscription({
      type: 'subscription',
    });

    describe('Adding user subscription', () => {
      it('When user subscription is set, then it is stored in Redis', async () => {
        await cacheService.setSubscription(
          mockedUserWithSubscription.customerId,
          UserType.Individual,
          mockedSubscription,
        );

        const storedSubscription = await cacheService.getSubscription(mockedUserWithSubscription.customerId);

        expect(storedSubscription).toStrictEqual(mockedSubscription);
      });
    });

    describe('Fetching user subscription', () => {
      it('When subscription is cached, then the subscription is returned', async () => {
        const storedSubscription = await cacheService.getSubscription(mockedUserWithSubscription.customerId);

        expect(storedSubscription).toStrictEqual(mockedSubscription);
      });

      it('When no subscription is cached, then it returns null', async () => {
        const nonExistingUserInCache = getUser();

        const storedPromoCodes = await cacheService.getSubscription(nonExistingUserInCache.customerId);

        expect(storedPromoCodes).toBeNull();
      });
    });

    describe('Deleting user subscription', () => {
      it('When called, then it removes the user subscription from Redis', async () => {
        await cacheService.clearSubscription(mockedUserWithSubscription.customerId);

        const storedPromoCodes = await cacheService.getSubscription(mockedUserWithSubscription.customerId);

        expect(storedPromoCodes).toBeNull();
      });
    });
  });

  describe('Used coupons for a user', () => {
    const mockedExistingUserForPromoCodes = getUser();
    const mockedPromoCodes = ['PROMO_CODE', 'PROMO_CODE_1'];

    describe('Adding user promo codes to cache', () => {
      it('When promo codes are set, then they are stored in Redis', async () => {
        await cacheService.setUsedUserPromoCodes(mockedExistingUserForPromoCodes.customerId, mockedPromoCodes);

        const storedPromoCodes = await cacheService.getUsedUserPromoCodes(mockedExistingUserForPromoCodes.customerId);

        expect(storedPromoCodes).toStrictEqual(mockedPromoCodes);
      });
    });

    describe('Fetching user promo codes', () => {
      it('When promo codes are cached, then it returns an array of promo code strings', async () => {
        const storedPromoCodes = await cacheService.getUsedUserPromoCodes(mockedExistingUserForPromoCodes.customerId);

        expect(storedPromoCodes).toStrictEqual(mockedPromoCodes);
      });

      it('When no promo codes are cached, then it returns null', async () => {
        const nonExistingUserInCache = getUser();

        const storedPromoCodes = await cacheService.getUsedUserPromoCodes(nonExistingUserInCache.customerId);

        expect(storedPromoCodes).toBeNull();
      });
    });

    describe('Deleting user promo codes from cache', () => {
      it('When called, then it removes the used promo codes key for the given customer from Redis', async () => {
        await cacheService.clearUsedUserPromoCodes(mockedExistingUserForPromoCodes.customerId);

        const storedPromoCodes = await cacheService.getUsedUserPromoCodes(mockedExistingUserForPromoCodes.customerId);

        expect(storedPromoCodes).toBeNull();
      });
    });
  });

  describe('User tier', () => {
    const mockedUser = getUser();
    const mockedTier = newTier();

    test('When the user tier is set, then it is stored in Redis', async () => {
      await cacheService.setUserTier(mockedUser.uuid, mockedTier);

      const storedTier = await cacheService.getUserTier(mockedUser.uuid);

      expect(storedTier).toStrictEqual(mockedTier);
    });

    test('When the user has a cached tier, then it is fetched from redis', async () => {
      const storedTier = await cacheService.getUserTier(mockedUser.uuid);

      expect(storedTier).toStrictEqual(mockedTier);
    });

    test('When no tier is cached, then no tier is returned', async () => {
      const mockedNonExistingUserTier = getUser();

      const storedTier = await cacheService.getUserTier(mockedNonExistingUserTier.uuid);

      expect(storedTier).toBeNull();
    });
  });

  describe('Products shown to customers', () => {
    const products = [
      {
        id: 'prod_premium',
        name: 'Premium',
        prices: [
          {
            id: 'price_premium_monthly',
            productId: 'prod_premium',
            type: 'recurring' as const,
            commitmentPlan: true,
            amount: 21.99,
            currency: 'usd',
          },
        ],
      },
    ];

    test('When the products of a user type are cached in a currency, then they are fetched for that type and currency only', async () => {
      await cacheService.setAvailableProducts(UserType.Individual, 'usd', false, products);

      const individualUsdProducts = await cacheService.getAvailableProducts(UserType.Individual, 'usd', false);
      const individualEurProducts = await cacheService.getAvailableProducts(UserType.Individual, 'eur', false);
      const businessUsdProducts = await cacheService.getAvailableProducts(UserType.Business, 'usd', false);

      expect(individualUsdProducts).toStrictEqual(products);
      expect(individualEurProducts).toBeNull();
      expect(businessUsdProducts).toBeNull();
    });

    test('When the products are cached without a type or currency, then they are fetched without them', async () => {
      await cacheService.setAvailableProducts(undefined, undefined, false, products);

      const allProducts = await cacheService.getAvailableProducts(undefined, undefined, false);

      expect(allProducts).toStrictEqual(products);
    });

    test('When the preview products are cached, then they are kept apart from the products shown to everyone', async () => {
      await cacheService.setAvailableProducts(UserType.Individual, 'eur', true, products);

      const previewProducts = await cacheService.getAvailableProducts(UserType.Individual, 'eur', true);
      const shownProducts = await cacheService.getAvailableProducts(UserType.Individual, 'eur', false);

      expect(previewProducts).toStrictEqual(products);
      expect(shownProducts).toBeNull();
    });
  });

  describe('Prices of a product', () => {
    const prices = [
      {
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
      },
    ];

    test('When the prices of a product are cached, then they are fetched for that currency only', async () => {
      await cacheService.setProductPrices('prod_premium', 'usd', false, prices);

      const usdPrices = await cacheService.getProductPrices('prod_premium', 'usd', false);
      const eurPrices = await cacheService.getProductPrices('prod_premium', 'eur', false);

      expect(usdPrices).toStrictEqual(prices);
      expect(eurPrices).toBeNull();
    });

    test('When the preview prices of a product are cached, then they are kept apart from the prices shown to everyone', async () => {
      await cacheService.setProductPrices('prod_premium', 'eur', true, prices);

      const previewPrices = await cacheService.getProductPrices('prod_premium', 'eur', true);
      const shownPrices = await cacheService.getProductPrices('prod_premium', 'eur', false);

      expect(previewPrices).toStrictEqual(prices);
      expect(shownPrices).toBeNull();
    });
  });

  describe('Single use of payment confirmation tokens', () => {
    test('When a confirmation token is used for the first time, then it is accepted', async () => {
      await expect(cacheService.markConfirmationTokenAsUsed('ctoken_first_use')).resolves.toBe(true);
    });

    test('When a confirmation token was already used, then it is not accepted again', async () => {
      await cacheService.markConfirmationTokenAsUsed('ctoken_used_twice');

      await expect(cacheService.markConfirmationTokenAsUsed('ctoken_used_twice')).resolves.toBe(false);
    });
  });
});
