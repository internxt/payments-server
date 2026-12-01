import Logger from '../../Logger';
import CacheService from '../../services/cache.service';
import { TiersService } from '../../services/tiers.service';
import { UsersService } from '../../services/users.service';
import { DetermineUserTier, UserTierResult } from './DetermineUserTier';
import { Service, Tier } from './Tier';
import { User, UserType } from './User';

export class ApplyUserTier {
  constructor(
    private readonly determineUserTier: DetermineUserTier,
    private readonly tiersService: TiersService,
    private readonly usersService: UsersService,
    private readonly cacheService: CacheService,
  ) {}

  async apply(
    user: User & { email: string },
    userType: UserType.Individual | UserType.Business,
    purchased: 'subscription' | 'lifetime',
  ): Promise<UserTierResult> {
    const entitledPlan = await this.determineUserTier.determine(user, userType, purchased);
    const isFree = entitledPlan.source === 'free';
    const isLifetime = entitledPlan.source === 'lifetime';

    const isIndividualType = userType === UserType.Individual;
    const isBusinessType = userType === UserType.Business;

    if (isBusinessType && isFree) {
      Logger.warn(`User ${user.uuid} has no business plan to apply`);
      return entitledPlan;
    }

    const storedTier = await this.tiersService.getUserTier(user.id, userType);
    const freeTier = await this.tiersService.getTierProductsByProductsId('free');
    const entitledTier = isFree ? null : entitledPlan.tier;
    const tierToApply = entitledTier ?? freeTier;
    const maxSpaceBytesToApply = isFree
      ? freeTier.featuresPerService[Service.Drive].maxSpaceBytes
      : entitledPlan.maxSpaceBytes;

    if (isIndividualType) {
      await this.usersService.updateUser(user.customerId, { lifetime: isLifetime });
    }

    await this.tiersService.applyDriveFeatures(user, tierToApply, maxSpaceBytesToApply);
    await this.applyVpnFeatures(user, storedTier, tierToApply);
    await this.tiersService.applyMailFeatures(user, tierToApply);

    const shouldRemoveStoredTier = !entitledTier && storedTier;

    if (entitledTier) {
      await this.storeTier(user.id, storedTier, entitledTier);
    }

    if (shouldRemoveStoredTier) {
      await this.tiersService.deleteTierFromUser(user.id, storedTier.id);
    }

    await this.cacheService.clearUserCache(user.customerId, user.uuid);

    Logger.info(
      `Applied ${entitledPlan.source} plan to user ${user.uuid}: tier ${entitledTier?.id ?? 'none'}, features of ${tierToApply.id}, ${maxSpaceBytesToApply} bytes`,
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
