import { Service, Tier } from '../core/users/Tier';
import { User, UserType } from '../core/users/User';
import { StripeAdapter } from '../infrastructure/adapters/stripe.adapter';
import { Product, ProductPrice, ProductWithPrices } from '../types/products';
import CacheService from './cache.service';
import { UserNotFoundError } from '../errors/PaymentErrors';
import { NotFoundError } from '../errors/Errors';
import { TierNotFoundError, TiersService } from './tiers.service';
import { UserFeaturesOverridesService } from './userFeaturesOverride.service';
import { UsersService } from './users.service';

export class ProductsService {
  constructor(
    private readonly tiersService: TiersService,
    private readonly usersService: UsersService,
    private readonly userFeatureOverridesService: UserFeaturesOverridesService,
    private readonly stripeAdapter: StripeAdapter,
    private readonly cacheService: CacheService,
  ) {}

  /**
   * Returns the products shown to customers with their prices in the requested currency, so a client can show
   * the whole catalog with a single request. A product without prices cannot be bought, so it is left out.
   * Products and prices come from the same caches as the endpoints that return them one by one.
   */
  async getAvailableProducts(type?: UserType, currency?: string): Promise<ProductWithPrices[]> {
    const products = await this.getProducts(type);

    const productsWithPrices = await Promise.all(
      products.map(async (product) => ({
        ...product,
        prices: await this.getPricesByProductId(product.id, currency).catch((error) => {
          if (error instanceof NotFoundError) return [];
          throw error;
        }),
      })),
    );

    return productsWithPrices.filter((product) => product.prices.length > 0);
  }

  private async getProducts(type?: UserType): Promise<Product[]> {
    const cachedProducts = await this.cacheService.getProducts(type);
    if (cachedProducts) return cachedProducts;

    const stripeProducts = await this.stripeAdapter.getProducts(type);
    const products = stripeProducts.map((product) => ({
      id: product.id,
      name: product.name,
    }));

    if (products.length > 0) {
      await this.cacheService.setProducts(type, products);
    }

    return products;
  }

  async getPricesByProductId(productId: string, currency = 'eur'): Promise<ProductPrice[]> {
    const cachedPrices = await this.cacheService.getProductPrices(productId, currency);
    if (cachedPrices) return cachedPrices;

    const prices = await this.stripeAdapter.getPricesByProductId(productId, currency);

    if (prices.length === 0) {
      throw new NotFoundError(`No prices found for product ${productId}`);
    }

    await this.cacheService.setProductPrices(productId, currency, prices);

    return prices;
  }

  private async collectAllAvailableTiers(userUuid: string, ownersId?: string[]): Promise<Tier[]> {
    const availableTiers: Tier[] = [];

    try {
      const user = await this.usersService.findUserByUuid(userUuid);
      const userDirectTiers = await this.tiersService.getTiersProductsByUserId(user.id);
      availableTiers.push(...userDirectTiers);
    } catch (error) {
      if (error instanceof UserNotFoundError || error instanceof TierNotFoundError) return [];
      throw error;
    }

    if (ownersId && ownersId.length > 0) {
      const ownerTierPromises = ownersId.map(async (ownerUuid) => {
        try {
          const owner = await this.usersService.findUserByUuid(ownerUuid);
          const ownerTiers = await this.tiersService.getTiersProductsByUserId(owner.id).catch((err) => {
            if (err instanceof TierNotFoundError) return [];
            throw err;
          });
          return ownerTiers.filter((tier) => tier.featuresPerService[Service.Drive].workspaces.enabled);
        } catch (error) {
          if (error instanceof UserNotFoundError) return [];
          throw error;
        }
      });

      const ownerTiersArrays = await Promise.all(ownerTierPromises);
      const businessTiers = ownerTiersArrays.flat();
      availableTiers.push(...businessTiers);
    }

    const uniqueTiers = availableTiers.filter((tier, index, self) => index === self.findIndex((t) => t.id === tier.id));

    return uniqueTiers;
  }

  private getBestIndividualTier(availableTiers: Tier[]): Tier | undefined {
    const individualTiers = availableTiers.filter((tier) => !tier.featuresPerService[Service.Drive].workspaces.enabled);

    if (individualTiers.length === 0) {
      return undefined;
    }

    return individualTiers.reduce(
      (best, current) => (this.compareIndividualTiers(current, best) > 0 ? current : best),
      individualTiers[0],
    );
  }

  private getBestBusinessTier(availableTiers: Tier[]): Tier | undefined {
    const businessTiers = availableTiers.filter((tier) => tier.featuresPerService[Service.Drive].workspaces.enabled);

    if (businessTiers.length === 0) {
      return undefined;
    }

    return businessTiers.reduce(
      (best, current) => (this.compareBusinessTiers(current, best) > 0 ? current : best),
      businessTiers[0],
    );
  }

  private compareIndividualTiers(tierA: Tier, tierB: Tier): number {
    const best = tierA.featuresPerService[Service.Drive].maxSpaceBytes;
    const current = tierB.featuresPerService[Service.Drive].maxSpaceBytes;

    return best - current;
  }

  private compareBusinessTiers(bestTier: Tier, currentTier: Tier): number {
    const best = bestTier.featuresPerService[Service.Drive].workspaces.maxSpaceBytesPerSeat;
    const current = currentTier.featuresPerService[Service.Drive].workspaces.maxSpaceBytesPerSeat;

    return best - current;
  }

  private selectHighestTier(individualTier?: Tier, businessTier?: Tier): Tier | undefined {
    if (!individualTier && !businessTier) {
      return undefined;
    }

    if (!individualTier) return businessTier;
    if (!businessTier) return individualTier;

    return this.mergeTiers(individualTier, businessTier);
  }

  private countEnabledProducts(tier: Tier): number {
    return Object.values(tier.featuresPerService).filter((feature) => feature.enabled).length;
  }

  private mergeTiers(individualTier: Tier, businessTier: Tier): Tier {
    const individualEnabledCount = this.countEnabledProducts(individualTier);
    const businessEnabledCount = this.countEnabledProducts(businessTier);

    const tierWithMostProducts = businessEnabledCount > individualEnabledCount ? businessTier : individualTier;

    const mergedFeatures = {
      [Service.Drive]: {
        enabled:
          individualTier.featuresPerService[Service.Drive].enabled ||
          businessTier.featuresPerService[Service.Drive].enabled,
        maxSpaceBytes: individualTier.featuresPerService[Service.Drive].maxSpaceBytes,
        workspaces: businessTier.featuresPerService[Service.Drive].workspaces,
        passwordProtectedSharing: {
          enabled:
            individualTier.featuresPerService[Service.Drive].passwordProtectedSharing.enabled ||
            businessTier.featuresPerService[Service.Drive].passwordProtectedSharing.enabled,
        },
        restrictedItemsSharing: {
          enabled:
            individualTier.featuresPerService[Service.Drive].restrictedItemsSharing.enabled ||
            businessTier.featuresPerService[Service.Drive].restrictedItemsSharing.enabled,
        },
      },
      [Service.Backups]: {
        enabled:
          individualTier.featuresPerService[Service.Backups].enabled ||
          businessTier.featuresPerService[Service.Backups].enabled,
      },
      [Service.Antivirus]: {
        enabled:
          individualTier.featuresPerService[Service.Antivirus].enabled ||
          businessTier.featuresPerService[Service.Antivirus].enabled,
      },
      [Service.Meet]: {
        enabled:
          individualTier.featuresPerService[Service.Meet].enabled ||
          businessTier.featuresPerService[Service.Meet].enabled,
        paxPerCall: Math.max(
          individualTier.featuresPerService[Service.Meet].paxPerCall,
          businessTier.featuresPerService[Service.Meet].paxPerCall,
        ),
      },
      [Service.Mail]: {
        enabled:
          individualTier.featuresPerService[Service.Mail].enabled ||
          businessTier.featuresPerService[Service.Mail].enabled,
        addressesPerUser: Math.max(
          individualTier.featuresPerService[Service.Mail].addressesPerUser,
          businessTier.featuresPerService[Service.Mail].addressesPerUser,
        ),
      },
      [Service.Vpn]: tierWithMostProducts.featuresPerService[Service.Vpn],
      [Service.Cleaner]: {
        enabled:
          individualTier.featuresPerService[Service.Cleaner].enabled ||
          businessTier.featuresPerService[Service.Cleaner].enabled,
      },
      [Service.darkMonitor]: {
        enabled:
          individualTier.featuresPerService[Service.darkMonitor].enabled ||
          businessTier.featuresPerService[Service.darkMonitor].enabled,
      },
      [Service.Cli]: {
        enabled:
          individualTier.featuresPerService[Service.Cli].enabled ||
          businessTier.featuresPerService[Service.Cli].enabled,
      },
      [Service.rClone]: {
        enabled:
          individualTier.featuresPerService[Service.rClone].enabled ||
          businessTier.featuresPerService[Service.rClone].enabled,
      },
    };

    return {
      id: tierWithMostProducts.id,
      label: tierWithMostProducts.label,
      productId: tierWithMostProducts.productId,
      billingType: tierWithMostProducts.billingType,
      featuresPerService: mergedFeatures as Tier['featuresPerService'],
    };
  }

  private async determineUserTier(userUuid: User['uuid'], ownersId?: string[]): Promise<Tier | undefined> {
    const availableTiers = await this.collectAllAvailableTiers(userUuid, ownersId);

    if (availableTiers.length === 0) {
      return undefined;
    }

    const individualTier = this.getBestIndividualTier(availableTiers);
    const businessTier = this.getBestBusinessTier(availableTiers);

    return this.selectHighestTier(individualTier, businessTier);
  }

  private async applyUserFeatureOverrides(tier: Tier, userId: string): Promise<Tier> {
    const userOverrides = await this.userFeatureOverridesService.getCustomUserFeatures(userId);

    if (!userOverrides?.featuresPerService) {
      return tier;
    }

    const mergedFeatures = { ...tier.featuresPerService };

    Object.entries(userOverrides.featuresPerService).forEach(([service, overrideFeature]) => {
      const serviceKey = service as Service;

      if (mergedFeatures[serviceKey] && overrideFeature) {
        mergedFeatures[serviceKey] = {
          ...mergedFeatures[serviceKey],
          ...overrideFeature,
        } as any;
      }
    });

    return {
      ...tier,
      featuresPerService: mergedFeatures,
    };
  }

  async getApplicableTierForUser({ userUuid, ownersId }: { userUuid: string; ownersId?: string[] }): Promise<Tier> {
    const freeTier = await this.tiersService.getTierProductsByProductsId('free');
    const availableTier = await this.determineUserTier(userUuid, ownersId);
    const baseTier = availableTier ?? freeTier;

    try {
      const user = await this.usersService.findUserByUuid(userUuid);
      const mergedFeatures = await this.applyUserFeatureOverrides(baseTier, user.id);
      return mergedFeatures;
    } catch {
      return baseTier;
    }
  }
}
