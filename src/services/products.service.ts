import { Service, Tier } from '../core/users/Tier';
import { User, UserType } from '../core/users/User';
import { StripeAdapter } from '../infrastructure/adapters/stripe.adapter';
import { ProductPrice, ProductWithPrices } from '../types/products';
import { UserNotFoundError } from '../errors/PaymentErrors';
import { NotFoundError } from '../errors/Errors';
import { TierNotFoundError, TiersService } from './tiers.service';
import { UserFeaturesOverridesService } from './userFeaturesOverride.service';
import { FileVersioningFeature } from '../core/users/UserFeatureOverrides';
import { UsersService } from './users.service';
import Logger from '../Logger';

export class ProductsService {
  constructor(
    private readonly tiersService: TiersService,
    private readonly usersService: UsersService,
    private readonly userFeatureOverridesService: UserFeaturesOverridesService,
    private readonly stripeAdapter: StripeAdapter,
  ) {}

  /**
   * Returns the products shown to customers with their prices in the requested currency, so a client can show
   * the whole catalog with a single request. A product without prices cannot be bought, so it is left out.
   */
  async getAvailableProducts(type?: UserType, currency?: string, preview = false): Promise<ProductWithPrices[]> {
    const products = await this.stripeAdapter.getProducts(type, preview);

    const productsWithPrices = await Promise.all(
      products.map(async (product) => ({
        id: product.id,
        name: product.name,
        prices: await this.stripeAdapter.getPricesByProductId(product.id, currency, preview),
      })),
    );

    return productsWithPrices.filter((product) => product.prices.length > 0);
  }

  async getPricesByProductId(productId: string, currency?: string, preview = false): Promise<ProductPrice[]> {
    const prices = await this.stripeAdapter.getPricesByProductId(productId, currency, preview);

    if (prices.length === 0) {
      throw new NotFoundError(`No prices found for product ${productId}`);
    }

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
        fileVersioning: {
          enabled: Boolean(
            individualTier.featuresPerService[Service.Drive].fileVersioning?.enabled ||
            businessTier.featuresPerService[Service.Drive].fileVersioning?.enabled,
          ),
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
          enabled: overrideFeature.enabled,
        } as any;
      }
    });

    const fileVersioningOverride = userOverrides.featuresPerService[FileVersioningFeature];
    if (fileVersioningOverride) {
      mergedFeatures[Service.Drive] = {
        ...mergedFeatures[Service.Drive],
        fileVersioning: { enabled: fileVersioningOverride.enabled },
      };
    }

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
      return await this.applyUserFeatureOverrides(baseTier, user.id);
    } catch (error) {
      if (!(error instanceof UserNotFoundError)) {
        Logger.error(`[PRODUCTS/OVERRIDES]: Error ${(error as Error).message} applying overrides for user ${userUuid}`);
      }
      return baseTier;
    }
  }
}
