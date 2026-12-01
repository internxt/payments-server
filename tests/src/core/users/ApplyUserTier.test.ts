import { Service, Tier } from '../../../../src/core/users/Tier';
import { UserType } from '../../../../src/core/users/User';
import { UserTierResult } from '../../../../src/core/users/DetermineUserTier';
import { getUser, newTier } from '../../fixtures';
import { createTestServices } from '../../helpers/services-factory';

describe('Applying the tier of a user', () => {
  const {
    applyUserTier,
    determineUserTier,
    storageService,
    usersService,
    mailService,
    cacheService,
    usersRepository,
    tiersRepository,
    usersTiersRepository,
  } = createTestServices();

  const user = { ...getUser({ id: 'user-id', customerId: 'cus_user', uuid: 'user-uuid' }), email: 'user@internxt.com' };

  const tierWith = ({
    id,
    maxSpaceBytes,
    vpnFeatureId,
    mail = false,
    business = false,
  }: {
    id: string;
    maxSpaceBytes: number;
    vpnFeatureId?: string;
    mail?: boolean;
    business?: boolean;
  }): Tier => {
    const tier = newTier({ id, productId: id });
    tier.featuresPerService[Service.Drive].maxSpaceBytes = maxSpaceBytes;
    tier.featuresPerService[Service.Drive].foreignTierId = `drive_${id}`;
    tier.featuresPerService[Service.Drive].workspaces.enabled = business;
    tier.featuresPerService[Service.Vpn] = { enabled: !!vpnFeatureId, featureId: vpnFeatureId ?? 'no-vpn' };
    tier.featuresPerService[Service.Mail].enabled = mail;
    return tier;
  };

  const freeTier = tierWith({ id: 'free', maxSpaceBytes: 1 });

  const givenUser = ({ determined, currentTier }: { determined: UserTierResult; currentTier?: Tier }) => {
    const tiers = [freeTier, ...(currentTier ? [currentTier] : [])];
    jest.spyOn(determineUserTier, 'determine').mockResolvedValue(determined);
    jest
      .spyOn(tiersRepository, 'findByProductId')
      .mockImplementation(async ({ productId }) => tiers.find((tier) => tier.productId === productId) ?? null);
    jest
      .spyOn(tiersRepository, 'findByTierId')
      .mockImplementation(async (tierId) => tiers.find((tier) => tier.id === tierId) ?? null);
    jest
      .spyOn(usersTiersRepository, 'findTierIdByUserId')
      .mockResolvedValue(currentTier ? [{ id: 'row', userId: user.id, tierId: currentTier.id }] : []);
    jest.spyOn(usersTiersRepository, 'insertTierToUser').mockResolvedValue();
    jest.spyOn(usersTiersRepository, 'updateUserTier').mockResolvedValue(true);
    jest.spyOn(usersTiersRepository, 'deleteTierFromUser').mockResolvedValue(true);
    jest.spyOn(usersRepository, 'updateUser').mockResolvedValue(true);

    return {
      storage: jest.spyOn(storageService, 'updateUserStorageAndTier').mockResolvedValue(),
      enableVpn: jest.spyOn(usersService, 'enableVPNTier').mockResolvedValue(),
      disableVpn: jest.spyOn(usersService, 'disableVPNTier').mockResolvedValue(),
      reactivateMail: jest.spyOn(mailService, 'reactivateAccount').mockResolvedValue(),
      suspendMail: jest.spyOn(mailService, 'suspendAccount').mockResolvedValue(),
      clearCache: jest.spyOn(cacheService, 'clearUserCache').mockResolvedValue(),
    };
  };

  beforeEach(() => {
    jest.restoreAllMocks();
    jest.clearAllMocks();
  });

  test('When a free user gets a lifetime with a tier, then its storage and features are applied, the user is marked as lifetime and the tier is stored', async () => {
    const premium = tierWith({ id: 'premium', maxSpaceBytes: 1000, vpnFeatureId: 'vpn_premium', mail: true });
    const effects = givenUser({ determined: { source: 'lifetime', tier: premium, maxSpaceBytes: 3000 } });

    await applyUserTier.apply(user, UserType.Individual, 'lifetime');

    expect(determineUserTier.determine).toHaveBeenCalledWith(user, UserType.Individual, 'lifetime');
    expect(effects.storage).toHaveBeenCalledWith('user-uuid', 3000, 'drive_premium');
    expect(effects.enableVpn).toHaveBeenCalledWith('user-uuid', 'vpn_premium');
    expect(effects.reactivateMail).toHaveBeenCalledWith('user-uuid');
    expect(usersRepository.updateUser).toHaveBeenCalledWith('cus_user', { lifetime: true });
    expect(usersTiersRepository.insertTierToUser).toHaveBeenCalledWith('user-id', 'premium');
    expect(effects.clearCache).toHaveBeenCalledWith('cus_user', 'user-uuid');
  });

  test('When the purchase has no tier, then the free features are applied with the purchased storage and the stored tier of that plan is removed', async () => {
    const essential = tierWith({ id: 'essential', maxSpaceBytes: 500, mail: true });
    const effects = givenUser({
      determined: { source: 'subscription', tier: null, maxSpaceBytes: 2000 },
      currentTier: essential,
    });

    await applyUserTier.apply(user, UserType.Individual, 'subscription');

    expect(effects.storage).toHaveBeenCalledWith('user-uuid', 2000, 'drive_free');
    expect(effects.suspendMail).toHaveBeenCalledWith('user-uuid');
    expect(effects.disableVpn).not.toHaveBeenCalled();
    expect(usersTiersRepository.deleteTierFromUser).toHaveBeenCalledWith('user-id', 'essential');
    expect(usersRepository.updateUser).toHaveBeenCalledWith('cus_user', { lifetime: false });
  });

  test('When the user is left with nothing, then the free tier and its storage are applied and the stored tier is removed', async () => {
    const essential = tierWith({ id: 'essential', maxSpaceBytes: 500, vpnFeatureId: 'vpn_essential' });
    const effects = givenUser({ determined: { source: 'free' }, currentTier: essential });

    await applyUserTier.apply(user, UserType.Individual, 'subscription');

    expect(effects.storage).toHaveBeenCalledWith('user-uuid', 1, 'drive_free');
    expect(effects.disableVpn).toHaveBeenCalledWith('user-uuid', 'vpn_essential');
    expect(usersTiersRepository.deleteTierFromUser).toHaveBeenCalledWith('user-id', 'essential');
  });

  test('When the user moves to another plan, then the new VPN replaces the previous one and the stored tier is replaced', async () => {
    const essential = tierWith({ id: 'essential', maxSpaceBytes: 500, vpnFeatureId: 'vpn_essential' });
    const premium = tierWith({ id: 'premium', maxSpaceBytes: 1000, vpnFeatureId: 'vpn_premium' });
    const effects = givenUser({
      determined: { source: 'subscription', tier: premium, maxSpaceBytes: 1000 },
      currentTier: essential,
    });

    await applyUserTier.apply(user, UserType.Individual, 'subscription');

    expect(effects.enableVpn).toHaveBeenCalledWith('user-uuid', 'vpn_premium');
    expect(effects.disableVpn).not.toHaveBeenCalled();
    expect(usersTiersRepository.updateUserTier).toHaveBeenCalledWith('user-id', 'essential', 'premium');
  });

  test('When the user moves to a paid plan without VPN, then the previous VPN is removed and the stored tier is replaced', async () => {
    const premium = tierWith({ id: 'premium', maxSpaceBytes: 1000, vpnFeatureId: 'vpn_premium' });
    const essential = tierWith({ id: 'essential', maxSpaceBytes: 500 });
    const effects = givenUser({
      determined: { source: 'subscription', tier: essential, maxSpaceBytes: 500 },
      currentTier: premium,
    });

    await applyUserTier.apply(user, UserType.Individual, 'subscription');

    expect(effects.enableVpn).not.toHaveBeenCalled();
    expect(effects.disableVpn).toHaveBeenCalledWith('user-uuid', 'vpn_premium');
    expect(usersTiersRepository.updateUserTier).toHaveBeenCalledWith('user-id', 'premium', 'essential');
  });

  test('When enabling the new VPN fails, then the stored tier is not replaced so a retry applies it again', async () => {
    const essential = tierWith({ id: 'essential', maxSpaceBytes: 500, vpnFeatureId: 'vpn_essential' });
    const premium = tierWith({ id: 'premium', maxSpaceBytes: 1000, vpnFeatureId: 'vpn_premium' });
    const effects = givenUser({
      determined: { source: 'subscription', tier: premium, maxSpaceBytes: 1000 },
      currentTier: essential,
    });
    effects.enableVpn.mockRejectedValue(new Error('VPN service is down'));

    await expect(applyUserTier.apply(user, UserType.Individual, 'subscription')).rejects.toThrow('VPN service is down');

    expect(usersTiersRepository.updateUserTier).not.toHaveBeenCalled();
  });

  test('When there is no business plan to apply, then the individual plan of the user is left untouched', async () => {
    const effects = givenUser({ determined: { source: 'free' } });

    await applyUserTier.apply(user, UserType.Business, 'subscription');

    expect(effects.storage).not.toHaveBeenCalled();
    expect(effects.suspendMail).not.toHaveBeenCalled();
    expect(usersTiersRepository.deleteTierFromUser).not.toHaveBeenCalled();
    expect(usersRepository.updateUser).not.toHaveBeenCalled();
  });

  test('When a user without any stored tier is left with nothing, then the free features are applied and nothing is removed', async () => {
    const effects = givenUser({ determined: { source: 'free' } });

    await applyUserTier.apply(user, UserType.Individual, 'subscription');

    expect(effects.storage).toHaveBeenCalledWith('user-uuid', 1, 'drive_free');
    expect(effects.disableVpn).not.toHaveBeenCalled();
    expect(usersTiersRepository.deleteTierFromUser).not.toHaveBeenCalled();
    expect(usersTiersRepository.insertTierToUser).not.toHaveBeenCalled();
  });

  test('When the same tier is applied twice, then the second time leaves everything as the first and stores nothing new', async () => {
    const premium = tierWith({ id: 'premium', maxSpaceBytes: 1000, vpnFeatureId: 'vpn_premium' });
    const effects = givenUser({
      determined: { source: 'lifetime', tier: premium, maxSpaceBytes: 3000 },
      currentTier: premium,
    });

    await applyUserTier.apply(user, UserType.Individual, 'lifetime');
    await applyUserTier.apply(user, UserType.Individual, 'lifetime');

    expect(effects.storage).toHaveBeenNthCalledWith(1, 'user-uuid', 3000, 'drive_premium');
    expect(effects.storage).toHaveBeenNthCalledWith(2, 'user-uuid', 3000, 'drive_premium');
    expect(effects.disableVpn).not.toHaveBeenCalled();
    expect(usersTiersRepository.insertTierToUser).not.toHaveBeenCalled();
    expect(usersTiersRepository.updateUserTier).not.toHaveBeenCalled();
    expect(usersTiersRepository.deleteTierFromUser).not.toHaveBeenCalled();
  });

  test('When a business tier is applied, then it is rejected because workspaces are no longer offered, nothing is stored and whether the user owns a lifetime is left as it was', async () => {
    const businessPro = tierWith({ id: 'business_pro', maxSpaceBytes: 9000, business: true });
    const effects = givenUser({ determined: { source: 'subscription', tier: businessPro, maxSpaceBytes: 9000 } });

    await expect(applyUserTier.apply(user, UserType.Business, 'subscription')).rejects.toThrow(
      'Workspaces feature is not available anymore',
    );

    expect(effects.storage).not.toHaveBeenCalled();
    expect(usersTiersRepository.insertTierToUser).not.toHaveBeenCalled();
    expect(usersRepository.updateUser).not.toHaveBeenCalled();
  });
});
