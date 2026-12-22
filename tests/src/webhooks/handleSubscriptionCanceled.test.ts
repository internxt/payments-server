import { TierNotFoundError } from '../../../src/services/tiers.service';
import { getCreatedSubscription, getCustomer, getProduct, getUser, newTier } from '../fixtures';
import handleSubscriptionCanceled from '../../../src/webhooks/handleSubscriptionCanceled';
import { handleCancelPlan } from '../../../src/webhooks/utils/handleCancelPlan';
import { FREE_PLAN_BYTES_SPACE } from '../../../src/constants';
import { createTestServices } from '../helpers/services-factory';
import { Customer } from '../../../src/infrastructure/domain/entities/customer';
import { UserType } from '../../../src/core/users/User';

jest.mock('../../../src/webhooks/utils/handleCancelPlan');

const {
  paymentService,
  usersService,
  storageService,
  cacheService,
  objectStorageService,
  tiersService,
  preCreatedUserService,
  klaviyoTrackingService,
  stripeAdapter,
} = createTestServices();

beforeEach(() => {
  jest.clearAllMocks();
  jest.restoreAllMocks();
});

const spyOnCacheClearing = () => ({
  clearSubscription: jest.spyOn(cacheService, 'clearSubscription').mockResolvedValue(),
  clearUsedUserPromoCodes: jest.spyOn(cacheService, 'clearUsedUserPromoCodes').mockResolvedValue(),
  clearUserTier: jest.spyOn(cacheService, 'clearUserTier').mockResolvedValue(),
});

const cancelSubscription = (subscription: ReturnType<typeof getCreatedSubscription>) =>
  handleSubscriptionCanceled(
    storageService,
    usersService,
    paymentService,
    subscription,
    cacheService,
    objectStorageService,
    tiersService,
    preCreatedUserService,
    klaviyoTrackingService,
    stripeAdapter,
  );

describe('Process when a subscription is cancelled', () => {
  it('When the cancellation of a subscription that have Tier is requested, then it is cancelled successfully', async () => {
    const mockedUser = getUser();
    const mockedSubscription = getCreatedSubscription();
    const mockedProduct = getProduct({});
    const mockedCustomer = getCustomer();

    const getProductSpy = jest.spyOn(paymentService, 'getProduct').mockResolvedValue(mockedProduct as any);
    const getCustomerSPy = jest
      .spyOn(stripeAdapter, 'getCustomer')
      .mockResolvedValue(Customer.toDomain(mockedCustomer));
    const findUserByCustomerIdSpy = jest.spyOn(usersService, 'findUserByCustomerID').mockResolvedValue(mockedUser);
    const trackCancellationSpy = jest
      .spyOn(klaviyoTrackingService, 'trackSubscriptionCancelled')
      .mockResolvedValue(undefined);
    const cacheClearing = spyOnCacheClearing();
    await handleSubscriptionCanceled(
      storageService,
      usersService,
      paymentService,
      mockedSubscription,
      cacheService,
      objectStorageService,
      tiersService,
      preCreatedUserService,
      klaviyoTrackingService,
      stripeAdapter,
    );

    expect(getProductSpy).toHaveBeenCalledWith(mockedSubscription.items.data[0].price.product);
    expect(getCustomerSPy).toHaveBeenCalledWith(mockedSubscription.customer);
    expect(findUserByCustomerIdSpy).toHaveBeenCalledWith(mockedSubscription.customer);
    expect(handleCancelPlan).toHaveBeenCalledWith({
      customerId: mockedSubscription.customer,
      customerEmail: mockedCustomer.email,
      productId: mockedSubscription.items.data[0].price.product,
      usersService,
      tiersService,
      preCreatedUserService,
    });
    expect(trackCancellationSpy).toHaveBeenCalledWith(mockedCustomer.email);
    expect(cacheClearing.clearSubscription).toHaveBeenCalledWith(mockedSubscription.customer, UserType.Individual);
    expect(cacheClearing.clearUsedUserPromoCodes).toHaveBeenCalledWith(mockedSubscription.customer);
    expect(cacheClearing.clearUserTier).toHaveBeenCalledWith(mockedUser.uuid);
    expect(cacheClearing.clearUserTier.mock.invocationCallOrder[0]).toBeGreaterThan(
      (handleCancelPlan as jest.Mock).mock.invocationCallOrder[0],
    );
  });

  it('When the cancellation of a subscription that does not have a Tier is requested, then should cancel it using the old way', async () => {
    const mockedUser = getUser();
    const mockedSubscription = getCreatedSubscription();
    const mockedProduct = getProduct({});
    const mockedCustomer = getCustomer();
    const mockedFreeTier = newTier({
      featuresPerService: {
        drive: {
          maxSpaceBytes: FREE_PLAN_BYTES_SPACE,
          foreignTierId: 'free',
        },
      } as any,
    });
    const tierNotFoundError = new TierNotFoundError('Tier not found');

    jest.spyOn(tiersService, 'getTierProductsByProductsId').mockResolvedValue(mockedFreeTier);
    const getProductSpy = jest.spyOn(paymentService, 'getProduct').mockResolvedValue(mockedProduct as any);
    const getCustomerSPy = jest
      .spyOn(stripeAdapter, 'getCustomer')
      .mockResolvedValue(Customer.toDomain(mockedCustomer));
    const findUserByCustomerIdSpy = jest.spyOn(usersService, 'findUserByCustomerID').mockResolvedValue(mockedUser);
    let isStorageUpdated = false;
    const changeStorageSpy = jest.spyOn(storageService, 'updateUserStorageAndTier').mockImplementation(async () => {
      await new Promise((resolve) => setImmediate(resolve));
      isStorageUpdated = true;
    });
    const cacheClearing = spyOnCacheClearing();
    let wasStorageUpdatedWhenCacheCleared = false;
    cacheClearing.clearUserTier.mockImplementation(async () => {
      wasStorageUpdatedWhenCacheCleared = isStorageUpdated;
    });
    (handleCancelPlan as jest.Mock).mockRejectedValue(tierNotFoundError);

    await handleSubscriptionCanceled(
      storageService,
      usersService,
      paymentService,
      mockedSubscription,
      cacheService,
      objectStorageService,
      tiersService,
      preCreatedUserService,
      klaviyoTrackingService,
      stripeAdapter,
    );

    expect(getProductSpy).toHaveBeenCalledWith(mockedSubscription.items.data[0].price.product);
    expect(getCustomerSPy).toHaveBeenCalledWith(mockedSubscription.customer);
    expect(findUserByCustomerIdSpy).toHaveBeenCalledWith(mockedSubscription.customer);
    expect(handleCancelPlan).rejects.toThrow(tierNotFoundError);
    expect(changeStorageSpy).toHaveBeenCalledWith(
      mockedUser.uuid,
      mockedFreeTier.featuresPerService.drive.maxSpaceBytes,
      mockedFreeTier.featuresPerService.drive.foreignTierId,
    );
    expect(cacheClearing.clearUserTier).toHaveBeenCalledWith(mockedUser.uuid);
    expect(wasStorageUpdatedWhenCacheCleared).toBe(true);
  });

  it('When the cancellation of a subscription has a Tier but an unknown error occurs, then an error indicating so is thrown', async () => {
    const mockedUser = getUser();
    const mockedSubscription = getCreatedSubscription();
    const mockedProduct = getProduct({});
    const mockedCustomer = getCustomer();
    const randomError = new Error('Tier not found');

    jest.spyOn(paymentService, 'getProduct').mockResolvedValue(mockedProduct as any);
    jest.spyOn(stripeAdapter, 'getCustomer').mockResolvedValue(Customer.toDomain(mockedCustomer));
    jest.spyOn(usersService, 'findUserByCustomerID').mockResolvedValue(mockedUser);
    const cacheClearing = spyOnCacheClearing();
    (handleCancelPlan as jest.Mock).mockRejectedValue(randomError);

    await expect(
      handleSubscriptionCanceled(
        storageService,
        usersService,
        paymentService,
        mockedSubscription,
        cacheService,
        objectStorageService,
        tiersService,
        preCreatedUserService,
        klaviyoTrackingService,
        stripeAdapter,
      ),
    ).rejects.toThrow(randomError);
    expect(cacheClearing.clearUserTier).toHaveBeenCalledWith(mockedUser.uuid);
  });

  it('When the cancelled subscription is a business one without a Tier, then the workspace is destroyed and the business cache is cleared after it', async () => {
    const mockedUser = getUser();
    const mockedSubscription = getCreatedSubscription();
    const mockedProduct = getProduct({ userType: UserType.Business });
    const mockedCustomer = getCustomer();

    jest.spyOn(paymentService, 'getProduct').mockResolvedValue(mockedProduct as any);
    jest.spyOn(stripeAdapter, 'getCustomer').mockResolvedValue(Customer.toDomain(mockedCustomer));
    jest.spyOn(usersService, 'findUserByCustomerID').mockResolvedValue(mockedUser);
    const destroyWorkspaceSpy = jest.spyOn(usersService, 'destroyWorkspace').mockResolvedValue();
    const cacheClearing = spyOnCacheClearing();
    (handleCancelPlan as jest.Mock).mockRejectedValue(new TierNotFoundError('Tier not found'));

    await cancelSubscription(mockedSubscription);

    expect(destroyWorkspaceSpy).toHaveBeenCalledWith(mockedUser.uuid);
    expect(cacheClearing.clearSubscription).toHaveBeenCalledWith(mockedSubscription.customer, UserType.Business);
    expect(cacheClearing.clearSubscription.mock.invocationCallOrder[0]).toBeGreaterThan(
      destroyWorkspaceSpy.mock.invocationCallOrder[0],
    );
  });

  it('When the user has a lifetime plan, then the plan is kept and the cache is cleared', async () => {
    const mockedUser = getUser({ lifetime: true });
    const mockedSubscription = getCreatedSubscription();
    const mockedProduct = getProduct({});
    const mockedCustomer = getCustomer();

    jest.spyOn(paymentService, 'getProduct').mockResolvedValue(mockedProduct as any);
    jest.spyOn(stripeAdapter, 'getCustomer').mockResolvedValue(Customer.toDomain(mockedCustomer));
    jest.spyOn(usersService, 'findUserByCustomerID').mockResolvedValue(mockedUser);
    const cacheClearing = spyOnCacheClearing();

    await cancelSubscription(mockedSubscription);

    expect(handleCancelPlan).not.toHaveBeenCalled();
    expect(cacheClearing.clearSubscription).toHaveBeenCalledWith(mockedSubscription.customer, UserType.Individual);
    expect(cacheClearing.clearUsedUserPromoCodes).toHaveBeenCalledWith(mockedSubscription.customer);
    expect(cacheClearing.clearUserTier).toHaveBeenCalledWith(mockedUser.uuid);
  });
});
