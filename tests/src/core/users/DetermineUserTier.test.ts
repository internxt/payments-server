import Stripe from 'stripe';
import { getCreatedSubscription, getCustomer, getInvoice, getPrice, getUser, newTier } from '../../fixtures';
import { Service, Tier } from '../../../../src/core/users/Tier';
import { UserType } from '../../../../src/core/users/User';
import { createTestServices } from '../../helpers/services-factory';
import { FREE_PLAN_BYTES_SPACE } from '../../../../src/constants';

describe('Determining the tier of a user', () => {
  const { stripe, determineUserTier, tiersRepository, usersTiersRepository, productsRepository } = createTestServices();

  const customer = getCustomer({ id: 'cus_main', email: 'user@internxt.com' });
  const user = getUser({ id: 'user-id', customerId: 'cus_main' });

  const tierWithSpace = (productId: string, billingType: Tier['billingType'], maxSpaceBytes: number): Tier => {
    const tier = newTier({ id: `tier_${productId}_${billingType}`, productId, billingType });
    tier.featuresPerService[Service.Drive].maxSpaceBytes = maxSpaceBytes;
    return tier;
  };

  const stripeList = <T>(items: T[], firstPage: T[] = items) =>
    Object.assign(Promise.resolve({ object: 'list', data: firstPage, has_more: firstPage.length < items.length }), {
      autoPagingToArray: async () => items,
    });

  const lifetimePrice = (productId: string, maxSpaceBytes: string) =>
    getPrice({ id: `price_${productId}`, product: productId, metadata: { planType: 'one_time', maxSpaceBytes } });

  const subscriptionPrice = (productId: string, maxSpaceBytes: string, metadata: Stripe.Metadata = {}) =>
    getPrice({
      id: `price_${productId}`,
      product: { id: productId } as Stripe.Product,
      type: 'recurring',
      metadata: { planType: 'subscription', maxSpaceBytes, ...metadata },
    });

  const paidByCard = (price: Stripe.Price, paymentIntentId: string) =>
    getInvoice({
      status: 'paid',
      lines: { data: [{ pricing: { price_details: { price: price.id, product: price.product as string } } }] },
      payments: { data: [{ status: 'paid', payment: { type: 'payment_intent', payment_intent: paymentIntentId } }] },
    });

  const paidOutsideStripe = (price: Stripe.Price) =>
    getInvoice({
      status: 'paid',
      lines: { data: [{ pricing: { price_details: { price: price.id, product: price.product as string } } }] },
      payments: { data: [] },
    });

  const activeSubscription = (price: Stripe.Price, productType?: string) =>
    getCreatedSubscription({
      status: 'active',
      plan: { product: { id: (price.product as Stripe.Product).id, metadata: { type: productType } } },
      items: { data: [{ price: { id: price.id, product: (price.product as Stripe.Product).id } }] },
    } as unknown as Partial<Stripe.Subscription>);

  const mockStripe = ({
    customers = [customer],
    invoicesByCustomer = {},
    firstPageOfInvoices = {},
    prices = [],
    subscriptions = [],
    charges = [],
  }: {
    customers?: Stripe.Customer[];
    invoicesByCustomer?: Record<string, Stripe.Invoice[]>;
    firstPageOfInvoices?: Record<string, Stripe.Invoice[]>;
    prices?: Stripe.Price[];
    subscriptions?: Stripe.Subscription[];
    charges?: Pick<Stripe.Charge, 'id' | 'refunded' | 'disputed'>[];
  }) => {
    jest.spyOn(stripe.customers, 'retrieve').mockResolvedValue(customer as any);
    jest.spyOn(stripe.customers, 'list').mockReturnValue(stripeList(customers) as any);
    jest
      .spyOn(stripe.invoices, 'list')
      .mockImplementation(((params: Stripe.InvoiceListParams) =>
        stripeList(
          invoicesByCustomer[params.customer as string] ?? [],
          firstPageOfInvoices[params.customer as string],
        )) as any);
    jest
      .spyOn(stripe.prices, 'retrieve')
      .mockImplementation((async (priceId: string) => prices.find((price) => price.id === priceId)) as any);
    jest
      .spyOn(stripe.paymentIntents, 'retrieve')
      .mockImplementation((async (paymentIntentId: string) => ({ latest_charge: `ch_of_${paymentIntentId}` })) as any);
    jest
      .spyOn(stripe.charges, 'retrieve')
      .mockImplementation(
        (async (chargeId: string) =>
          charges.find((charge) => charge.id === chargeId) ?? { refunded: false, disputed: false }) as any,
      );
    jest.spyOn(stripe.subscriptions, 'list').mockResolvedValue({ data: subscriptions } as any);
  };

  const mockTiers = ({ tiers = [], storedTiers = [] }: { tiers?: Tier[]; storedTiers?: Tier[] }) => {
    const allTiers = [...tiers, ...storedTiers];
    jest
      .spyOn(tiersRepository, 'findByProductId')
      .mockImplementation(
        async ({ productId, billingType }) =>
          allTiers.find(
            (tier) => tier.productId === productId && (billingType === undefined || tier.billingType === billingType),
          ) ?? null,
      );
    jest
      .spyOn(tiersRepository, 'findByTierId')
      .mockImplementation(async (tierId) => allTiers.find((tier) => tier.id === tierId) ?? null);
    jest
      .spyOn(usersTiersRepository, 'findTierIdByUserId')
      .mockResolvedValue(storedTiers.map((tier) => ({ id: `row_${tier.id}`, userId: user.id, tierId: tier.id })));
  };

  beforeEach(() => {
    jest.restoreAllMocks();
    jest.clearAllMocks();
  });

  describe('Individual users', () => {
    test('When the user has never bought anything, then they are free', async () => {
      mockStripe({});
      mockTiers({});

      const result = await determineUserTier.determine(user, UserType.Individual, 'subscription');

      expect(result).toStrictEqual({ source: 'free' });
    });

    test('When the user has an active subscription whose product has a tier, then they get that tier and its storage', async () => {
      const essentialPrice = subscriptionPrice('prod_essential', '500');
      const essentialTier = tierWithSpace('prod_essential', 'subscription', 200);
      mockStripe({ prices: [essentialPrice], subscriptions: [activeSubscription(essentialPrice)] });
      mockTiers({ tiers: [essentialTier] });

      const result = await determineUserTier.determine(user, UserType.Individual, 'subscription');

      expect(result).toStrictEqual({
        source: 'subscription',
        tier: essentialTier,
        maxSpaceBytes: 200,
      });
    });

    test('When the user has an active subscription whose product has no tier, then they get no tier and the storage of the price', async () => {
      const tierlessPrice = subscriptionPrice('prod_tierless_sub', '500');
      mockStripe({ prices: [tierlessPrice], subscriptions: [activeSubscription(tierlessPrice)] });
      mockTiers({});

      const result = await determineUserTier.determine(user, UserType.Individual, 'subscription');

      expect(result).toStrictEqual({ source: 'subscription', tier: null, maxSpaceBytes: 500 });
    });

    test('When the price of a subscription without a tier has no storage set, then the subscription grants nothing and the user is free', async () => {
      const priceWithoutStorage = getPrice({
        id: 'price_without_storage',
        product: { id: 'prod_without_storage' } as Stripe.Product,
        type: 'recurring',
        metadata: { planType: 'subscription' },
      });
      mockStripe({ prices: [priceWithoutStorage], subscriptions: [activeSubscription(priceWithoutStorage)] });
      mockTiers({});

      const result = await determineUserTier.determine(user, UserType.Individual, 'subscription');

      expect(result).toStrictEqual({ source: 'free' });
    });

    test('When the price of the subscription is only sold in dollars, then the tier is still determined', async () => {
      const dollarPrice = getPrice({
        ...subscriptionPrice('prod_dollar', '700'),
        currency: 'usd',
        currency_options: {},
      });
      mockStripe({ prices: [dollarPrice], subscriptions: [activeSubscription(dollarPrice)] });
      mockTiers({});

      const result = await determineUserTier.determine(user, UserType.Individual, 'subscription');

      expect(result).toStrictEqual({ source: 'subscription', tier: null, maxSpaceBytes: 700 });
    });

    test('When the user has bought one lifetime with a tier, then they get that tier and the storage of the purchase', async () => {
      const premiumPrice = lifetimePrice('prod_premium', '1000');
      const premiumTier = tierWithSpace('prod_premium', 'lifetime', 1000);
      mockStripe({
        invoicesByCustomer: { cus_main: [paidByCard(premiumPrice, 'pi_premium')] },
        prices: [premiumPrice],
      });
      mockTiers({ tiers: [premiumTier] });

      const result = await determineUserTier.determine(user, UserType.Individual, 'lifetime');

      expect(result).toStrictEqual({
        source: 'lifetime',
        tier: premiumTier,
        maxSpaceBytes: 1000,
      });
    });

    test('When the user has bought several lifetimes on accounts with the same email, then they get the highest tier and the storage of all of them added up', async () => {
      const otherAccount = getCustomer({ id: 'cus_other', email: 'user@internxt.com' });
      const premiumPrice = lifetimePrice('prod_premium', '1000');
      const ultimatePrice = lifetimePrice('prod_ultimate', '5000');
      const premiumTier = tierWithSpace('prod_premium', 'lifetime', 1000);
      const ultimateTier = tierWithSpace('prod_ultimate', 'lifetime', 5000);
      mockStripe({
        customers: [customer, otherAccount],
        invoicesByCustomer: {
          cus_main: [paidByCard(premiumPrice, 'pi_premium')],
          cus_other: [paidByCard(ultimatePrice, 'pi_ultimate')],
        },
        prices: [premiumPrice, ultimatePrice],
      });
      mockTiers({ tiers: [premiumTier, ultimateTier] });

      const result = await determineUserTier.determine(user, UserType.Individual, 'lifetime');

      expect(result).toStrictEqual({
        source: 'lifetime',
        tier: ultimateTier,
        maxSpaceBytes: 6000,
      });
    });

    test('When the user has only bought lifetimes without a tier, then they get no tier and the purchased storage added up', async () => {
      const firstPrice = lifetimePrice('prod_tierless_a', '1000');
      const secondPrice = lifetimePrice('prod_tierless_b', '2000');
      mockStripe({
        invoicesByCustomer: { cus_main: [paidByCard(firstPrice, 'pi_a'), paidByCard(secondPrice, 'pi_b')] },
        prices: [firstPrice, secondPrice],
      });
      mockTiers({});

      const result = await determineUserTier.determine(user, UserType.Individual, 'lifetime');

      expect(result).toStrictEqual({ source: 'lifetime', tier: null, maxSpaceBytes: 3000 });
    });

    test('When a lifetime is bought by a user with an active subscription, then the lifetime wins', async () => {
      const premiumPrice = lifetimePrice('prod_premium', '1000');
      const premiumTier = tierWithSpace('prod_premium', 'lifetime', 1000);
      const essentialPrice = subscriptionPrice('prod_essential', '500');
      const essentialTier = tierWithSpace('prod_essential', 'subscription', 500);
      mockStripe({
        invoicesByCustomer: { cus_main: [paidByCard(premiumPrice, 'pi_premium')] },
        prices: [premiumPrice, essentialPrice],
        subscriptions: [activeSubscription(essentialPrice)],
      });
      mockTiers({ tiers: [premiumTier, essentialTier] });

      const result = await determineUserTier.determine(user, UserType.Individual, 'lifetime');

      expect(result).toStrictEqual({
        source: 'lifetime',
        tier: premiumTier,
        maxSpaceBytes: 1000,
      });
    });

    test('When a subscription is bought by a user who owns a lifetime, then the subscription is applied', async () => {
      const premiumPrice = lifetimePrice('prod_premium', '1000');
      const premiumTier = tierWithSpace('prod_premium', 'lifetime', 1000);
      const ultimatePrice = subscriptionPrice('prod_ultimate', '5000');
      const ultimateTier = tierWithSpace('prod_ultimate', 'subscription', 5000);
      mockStripe({
        invoicesByCustomer: { cus_main: [paidByCard(premiumPrice, 'pi_premium')] },
        prices: [premiumPrice, ultimatePrice],
        subscriptions: [activeSubscription(ultimatePrice)],
      });
      mockTiers({ tiers: [premiumTier, ultimateTier] });

      const result = await determineUserTier.determine(user, UserType.Individual, 'subscription');

      expect(result).toStrictEqual({
        source: 'subscription',
        tier: ultimateTier,
        maxSpaceBytes: 5000,
      });
    });

    test('When a subscription is bought but it is no longer active, then the lifetimes the user owns are applied', async () => {
      const premiumPrice = lifetimePrice('prod_premium', '1000');
      const premiumTier = tierWithSpace('prod_premium', 'lifetime', 1000);
      mockStripe({
        invoicesByCustomer: { cus_main: [paidByCard(premiumPrice, 'pi_premium')] },
        prices: [premiumPrice],
      });
      mockTiers({ tiers: [premiumTier] });

      const result = await determineUserTier.determine(user, UserType.Individual, 'subscription');

      expect(result).toStrictEqual({
        source: 'lifetime',
        tier: premiumTier,
        maxSpaceBytes: 1000,
      });
    });

    test('When one of the lifetimes was fully refunded and another was disputed, then neither of them counts', async () => {
      const keptPrice = lifetimePrice('prod_kept', '1000');
      const refundedPrice = lifetimePrice('prod_refunded', '2000');
      const disputedPrice = lifetimePrice('prod_disputed', '4000');
      mockStripe({
        invoicesByCustomer: {
          cus_main: [
            paidByCard(keptPrice, 'pi_kept'),
            paidByCard(refundedPrice, 'pi_refunded'),
            paidByCard(disputedPrice, 'pi_disputed'),
          ],
        },
        prices: [keptPrice, refundedPrice, disputedPrice],
        charges: [
          { id: 'ch_of_pi_refunded', refunded: true, disputed: false },
          { id: 'ch_of_pi_disputed', refunded: false, disputed: true },
        ],
      });
      mockTiers({});

      const result = await determineUserTier.determine(user, UserType.Individual, 'lifetime');

      expect(result).toStrictEqual({ source: 'lifetime', tier: null, maxSpaceBytes: 1000 });
    });

    test('When a lifetime was paid outside Stripe, like a license code, then it counts', async () => {
      const licensePrice = lifetimePrice('prod_license', '3000');
      mockStripe({ invoicesByCustomer: { cus_main: [paidOutsideStripe(licensePrice)] }, prices: [licensePrice] });
      mockTiers({});

      const result = await determineUserTier.determine(user, UserType.Individual, 'lifetime');

      expect(result).toStrictEqual({ source: 'lifetime', tier: null, maxSpaceBytes: 3000 });
    });

    test('When support granted a lifetime tier with no purchase behind it, then the user keeps that tier with the free plan storage', async () => {
      const grantedTier = tierWithSpace('prod_granted', 'lifetime', 5000);
      mockStripe({});
      mockTiers({ storedTiers: [grantedTier] });

      const result = await determineUserTier.determine(user, UserType.Individual, 'lifetime');

      expect(result).toStrictEqual({ source: 'lifetime', tier: grantedTier, maxSpaceBytes: FREE_PLAN_BYTES_SPACE });
    });

    test('When the user has more invoices than Stripe returns in one page, then the lifetimes in later pages also count', async () => {
      const firstPagePrice = lifetimePrice('prod_first_page', '1000');
      const laterPagePrice = lifetimePrice('prod_later_page', '2000');
      const firstPageInvoice = paidByCard(firstPagePrice, 'pi_first_page');
      const laterPageInvoice = paidByCard(laterPagePrice, 'pi_later_page');
      mockStripe({
        invoicesByCustomer: { cus_main: [firstPageInvoice, laterPageInvoice] },
        firstPageOfInvoices: { cus_main: [firstPageInvoice] },
        prices: [firstPagePrice, laterPagePrice],
      });
      mockTiers({});

      const result = await determineUserTier.determine(user, UserType.Individual, 'lifetime');

      expect(result).toStrictEqual({ source: 'lifetime', tier: null, maxSpaceBytes: 3000 });
    });

    test('When the tier is determined twice for a subscriber with a lifetime, then both results are the same and no subscription is cancelled', async () => {
      const premiumPrice = lifetimePrice('prod_premium', '1000');
      const premiumTier = tierWithSpace('prod_premium', 'lifetime', 1000);
      const essentialPrice = subscriptionPrice('prod_essential', '500');
      mockStripe({
        invoicesByCustomer: { cus_main: [paidByCard(premiumPrice, 'pi_premium')] },
        prices: [premiumPrice, essentialPrice],
        subscriptions: [activeSubscription(essentialPrice)],
      });
      mockTiers({ tiers: [premiumTier] });
      const cancelSpy = jest.spyOn(stripe.subscriptions, 'cancel');

      const firstResult = await determineUserTier.determine(user, UserType.Individual, 'lifetime');
      const secondResult = await determineUserTier.determine(user, UserType.Individual, 'lifetime');

      expect(secondResult).toStrictEqual(firstResult);
      expect(cancelSpy).not.toHaveBeenCalled();
    });
  });

  describe('Business users', () => {
    test('When the user has an active business subscription, then they get its tier and storage, even if they also own lifetimes', async () => {
      const businessPrice = subscriptionPrice('prod_business', '9000', { type: 'business' });
      const businessTier = tierWithSpace('prod_business', 'subscription', 9000);
      const premiumPrice = lifetimePrice('prod_premium', '1000');
      mockStripe({
        invoicesByCustomer: { cus_main: [paidByCard(premiumPrice, 'pi_premium')] },
        prices: [businessPrice, premiumPrice],
        subscriptions: [activeSubscription(businessPrice, 'business')],
      });
      mockTiers({ tiers: [businessTier] });
      jest.spyOn(productsRepository, 'findByType').mockResolvedValue([{ paymentGatewayId: 'prod_business' }] as any);

      const result = await determineUserTier.determine(user, UserType.Business, 'subscription');

      expect(result).toStrictEqual({
        source: 'subscription',
        tier: businessTier,
        maxSpaceBytes: 9000,
      });
    });

    test('When the user has no active business subscription, then they are free for business, even if they own lifetimes', async () => {
      const premiumPrice = lifetimePrice('prod_premium', '1000');
      mockStripe({
        invoicesByCustomer: { cus_main: [paidByCard(premiumPrice, 'pi_premium')] },
        prices: [premiumPrice],
      });
      mockTiers({});
      jest.spyOn(productsRepository, 'findByType').mockResolvedValue([]);

      const result = await determineUserTier.determine(user, UserType.Business, 'subscription');

      expect(result).toStrictEqual({ source: 'free' });
    });
  });
});
