import Logger from '../../Logger';
import CacheService from '../../services/cache.service';
import { TiersService } from '../../services/tiers.service';
import { UsersService } from '../../services/users.service';
import { ResolvePlanToApply, PlanToApply, PlanPurchase } from './ResolvePlanToApply';
import { Service, Tier } from './Tier';
import { User, UserType } from './User';

export class ApplyUserTier {
  constructor(
    private readonly resolvePlanToApply: ResolvePlanToApply,
    private readonly tiersService: TiersService,
    private readonly usersService: UsersService,
    private readonly cacheService: CacheService,
  ) {}

  async apply(user: User & { email: string }, purchase: PlanPurchase): Promise<PlanToApply> {
    const entitledPlan = await this.resolvePlanToApply.resolve(user, purchase);
    const isLifetime = entitledPlan.billingType === 'lifetime';

    const storedTier = await this.tiersService.getUserTier(user.id, UserType.Individual);
    const freeTier = await this.tiersService.getTierProductsByProductsId('free');
    const entitledTier = entitledPlan.tier;
    const tierToApply = entitledTier ?? freeTier;
    const maxSpaceBytesToApply = entitledPlan.maxSpaceBytes;

    await this.tiersService.applyDriveFeatures(user, tierToApply, maxSpaceBytesToApply);
    await this.applyVpnFeatures(user, storedTier, tierToApply);
    await this.tiersService.applyMailFeatures(user, tierToApply);

    await this.usersService.updateUser(user.customerId, { lifetime: isLifetime });

    if (entitledTier) {
      await this.storeTier(user.id, storedTier, entitledTier);
    }

    const shouldRemoveStoredTier = !entitledTier && storedTier;
    if (shouldRemoveStoredTier) {
      await this.tiersService.deleteTierFromUser(user.id, storedTier.id);
    }

    await this.cacheService.clearUserCache(user.customerId, user.uuid);

    Logger.info(
      `Applied ${entitledPlan.billingType} plan to user ${user.uuid}: tier ${entitledTier?.id ?? 'none'}, features of ${tierToApply.id}, ${maxSpaceBytesToApply} bytes`,
    );

    return entitledPlan;
  }

  private async storeTier(userId: User['id'], storedTier: Tier | null, entitledTier: Tier): Promise<void> {
    if (!storedTier) return this.tiersService.insertTierToUser(userId, entitledTier.id);
    if (storedTier.id !== entitledTier.id) {
      return this.tiersService.updateTierToUser(userId, storedTier.id, entitledTier.id);
    }
  }

  private async applyVpnFeatures(user: User & { email: string }, storedTier: Tier | null, tierToApply: Tier) {
    const vpnToApply = tierToApply.featuresPerService[Service.Vpn];
    const storedVpn = storedTier?.featuresPerService[Service.Vpn];

    if (vpnToApply.enabled) return this.tiersService.applyVpnFeatures(user, tierToApply);
    if (storedVpn?.enabled) await this.tiersService.removeVPNFeatures(user.uuid, storedVpn);
  }
}
