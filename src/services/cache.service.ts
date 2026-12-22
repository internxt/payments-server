import { UserSubscription, UserType } from '../core/users/User';
import Redis from 'ioredis';
import { type AppConfig } from '../config';
import { Tier } from '../core/users/Tier';
import Logger from '../Logger';
import { CONFIRMATION_TOKEN_MAX_AGE_IN_MINUTES } from '../constants';
import { ProductPrice, ProductWithPrices } from '../types/products';

const FIFTEEN_MINS_EXPIRATION_IN_SECONDS = 15 * 60;
const FOUR_HOURS_EXPIRATION_IN_SECONDS = 4 * 60 * 60;
const CONFIRMATION_TOKEN_EXPIRATION_IN_SECONDS = CONFIRMATION_TOKEN_MAX_AGE_IN_MINUTES * 60;

export default class CacheService {
  private readonly redis: Redis;
  constructor(config: AppConfig) {
    this.redis = new Redis(config.REDIS_HOST, {
      retryStrategy: (times) => {
        if (times > 10) {
          Logger.error('[CACHE SERVICE]: Max reconnection attempts reached. Giving up.');
          return undefined;
        }
        return Math.min(times * 500, 30000);
      },
      enableOfflineQueue: false,
      keepAlive: 10000,
      maxRetriesPerRequest: 5,
      showFriendlyErrorStack: true,
    });

    this.redis.on('error', (error) => {
      Logger.error(`[CACHE SERVICE]: Redis error: ${error.message}`);
    });
    this.redis.on('close', () => Logger.warn('[CACHE SERVICE]: Connection closed'));
    this.redis.on('end', () => Logger.error('[CACHE SERVICE]: Connection ended, no more retries'));
  }

  private buildSubscriptionKey(customerId: string, userType: UserType = UserType.Individual): string {
    return `subscription-${customerId}-${userType}`;
  }

  private buildUsedPromoCodesKey(customerId: string): string {
    return `used-promotion-codes-${customerId}`;
  }

  private buildUserTierKey(userUuid: string): string {
    return `user-tier-${userUuid}`;
  }

  private buildAvailableProductsKey(
    type: UserType | undefined,
    currency: string | undefined,
    preview: boolean,
  ): string {
    return `available-products-${type ?? 'all'}-${currency ?? 'default'}${preview ? '-preview' : ''}`;
  }

  private buildProductPricesKey(productId: string, currency: string | undefined, preview: boolean): string {
    return `product-prices-${productId}-${currency ?? 'default'}${preview ? '-preview' : ''}`;
  }

  private buildUsedConfirmationTokenKey(confirmationTokenId: string): string {
    return `used-confirmation-token-${confirmationTokenId}`;
  }

  private async safeAwait<T>(promise: Promise<T>): Promise<T | null> {
    try {
      return await promise;
    } catch (error) {
      Logger.error(`[CACHE SERVICE]: There was an error while accessing the cache. Error: ${error}`);

      return null;
    }
  }

  async ping(): Promise<'PONG'> {
    return this.redis.ping();
  }

  async close(): Promise<void> {
    try {
      await this.redis.quit();
    } catch (error) {
      Logger.warn(`[CACHE SERVICE]: Could not quit Redis gracefully, disconnecting: ${(error as Error).message}`);
      this.redis.disconnect(false);
    }
  }

  async getSubscription(
    customerId: string,
    userType: UserType = UserType.Individual,
  ): Promise<UserSubscription | null> {
    const cachedSubscription = await this.safeAwait(this.redis.get(this.buildSubscriptionKey(customerId, userType)));

    if (!cachedSubscription) {
      return null;
    }

    return JSON.parse(cachedSubscription);
  }

  async getUsedUserPromoCodes(customerId: string): Promise<string[] | null> {
    const cachedUsedPromoCodesByUser = await this.safeAwait(this.redis.get(this.buildUsedPromoCodesKey(customerId)));

    if (!cachedUsedPromoCodesByUser) {
      return null;
    }

    return JSON.parse(cachedUsedPromoCodesByUser) as string[];
  }

  async getUserTier(userUuid: string): Promise<Tier | null> {
    const cachedUserTier = await this.safeAwait(this.redis.get(this.buildUserTierKey(userUuid)));

    if (!cachedUserTier) {
      return null;
    }

    return JSON.parse(cachedUserTier) as Tier;
  }

  async getAvailableProducts(
    type: UserType | undefined,
    currency: string | undefined,
    preview: boolean,
  ): Promise<ProductWithPrices[] | null> {
    const cachedProducts = await this.safeAwait(
      this.redis.get(this.buildAvailableProductsKey(type, currency, preview)),
    );

    if (!cachedProducts) {
      return null;
    }

    return JSON.parse(cachedProducts) as ProductWithPrices[];
  }

  async getProductPrices(
    productId: string,
    currency: string | undefined,
    preview: boolean,
  ): Promise<ProductPrice[] | null> {
    const cachedPrices = await this.safeAwait(this.redis.get(this.buildProductPricesKey(productId, currency, preview)));

    if (!cachedPrices) {
      return null;
    }

    return JSON.parse(cachedPrices) as ProductPrice[];
  }

  async setSubscription(customerId: string, userType: UserType, subscription: UserSubscription): Promise<void> {
    await this.safeAwait(
      this.redis.set(
        this.buildSubscriptionKey(customerId, userType),
        JSON.stringify(subscription),
        'EX',
        FIFTEEN_MINS_EXPIRATION_IN_SECONDS,
      ),
    );
  }

  async setUsedUserPromoCodes(customerId: string, promoCodes: string[]): Promise<void> {
    await this.safeAwait(
      this.redis.set(
        this.buildUsedPromoCodesKey(customerId),
        JSON.stringify(promoCodes),
        'EX',
        FOUR_HOURS_EXPIRATION_IN_SECONDS,
      ),
    );
  }

  async setAvailableProducts(
    type: UserType | undefined,
    currency: string | undefined,
    preview: boolean,
    products: ProductWithPrices[],
  ): Promise<void> {
    await this.safeAwait(
      this.redis.set(
        this.buildAvailableProductsKey(type, currency, preview),
        JSON.stringify(products),
        'EX',
        FIFTEEN_MINS_EXPIRATION_IN_SECONDS,
      ),
    );
  }

  async setProductPrices(
    productId: string,
    currency: string | undefined,
    preview: boolean,
    prices: ProductPrice[],
  ): Promise<void> {
    await this.safeAwait(
      this.redis.set(
        this.buildProductPricesKey(productId, currency, preview),
        JSON.stringify(prices),
        'EX',
        FIFTEEN_MINS_EXPIRATION_IN_SECONDS,
      ),
    );
  }

  async setUserTier(userUuid: string, tier: Tier): Promise<void> {
    await this.safeAwait(
      this.redis.set(this.buildUserTierKey(userUuid), JSON.stringify(tier), 'EX', FIFTEEN_MINS_EXPIRATION_IN_SECONDS),
    );
  }

  async markConfirmationTokenAsUsed(confirmationTokenId: string): Promise<boolean> {
    const result = await this.redis.set(
      this.buildUsedConfirmationTokenKey(confirmationTokenId),
      '1',
      'EX',
      CONFIRMATION_TOKEN_EXPIRATION_IN_SECONDS,
      'NX',
    );

    return result === 'OK';
  }

  async clearSubscription(customerId: string, userType: UserType = UserType.Individual): Promise<void> {
    await this.safeAwait(this.redis.del(this.buildSubscriptionKey(customerId, userType)));
  }

  async clearUsedUserPromoCodes(customerId: string): Promise<void> {
    await this.safeAwait(this.redis.del(this.buildUsedPromoCodesKey(customerId)));
  }

  async clearUserTier(userUuid: string): Promise<void> {
    await this.safeAwait(this.redis.del(this.buildUserTierKey(userUuid)));
  }

  async clearUserCache(customerId: string, userUuid: string, userType: UserType = UserType.Individual): Promise<void> {
    await this.clearSubscription(customerId, userType);
    await this.clearUsedUserPromoCodes(customerId);
    await this.clearUserTier(userUuid);
  }
}
