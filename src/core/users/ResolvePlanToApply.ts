import { StripeProvider } from '../../app/integrations/stripe/provider';
import { FREE_PLAN_BYTES_SPACE } from '../../constants';
import { BadRequestError, NotFoundError } from '../../errors/Errors';
import { NotFoundSubscriptionError, RevokedPurchaseError } from '../../errors/PaymentErrors';
import { StripeAdapter } from '../../infrastructure/adapters/stripe.adapter';
import { PaidInvoice } from '../../infrastructure/domain/types';
import { PaymentService } from '../../services/payment.service';
import { TierNotFoundError, TiersService } from '../../services/tiers.service';
import { Service, Tier } from './Tier';
import { User } from './User';

export type PlanToApply = { billingType: Tier['billingType']; tier: Tier | null; maxSpaceBytes: number };

export type PlanPurchase = { billingType: Tier['billingType']; invoiceId: PaidInvoice['id'] };

export class ResolvePlanToApply {
  constructor(
    private readonly paymentService: PaymentService,
    private readonly tiersService: TiersService,
    private readonly stripeAdapter: StripeAdapter,
    private readonly stripe: StripeProvider,
  ) {}

  async resolve(user: User, purchase: PlanPurchase): Promise<PlanToApply> {
    switch (purchase.billingType) {
      case 'subscription':
        const subscription = await this.fromSubscription(user);

        if (!subscription) throw new BadRequestError(`Subscription for user ${user.uuid} not found`);

        return subscription;

      case 'lifetime': {
        const lifetime = await this.fromLifetimes(user, purchase.invoiceId);

        if (!lifetime) throw new BadRequestError(`Lifetime for user ${user.uuid} not found`);

        return lifetime;
      }
    }
  }

  private async fromSubscription(user: User): Promise<PlanToApply | null> {
    const subscription = await this.paymentService.getActiveSubscriptionEntity(user.customerId).catch((error) => {
      if (error instanceof NotFoundSubscriptionError) return null;
      throw error;
    });

    if (!subscription) return null;

    const price = await this.stripe.prices.getById(subscription.priceId);
    const tier = await this.findTier(price.productId, 'subscription');

    if (tier) {
      return { billingType: 'subscription', tier, maxSpaceBytes: tier.featuresPerService[Service.Drive].maxSpaceBytes };
    }

    if (!this.hasValidSpace(price.bytes)) return null;

    return { billingType: 'subscription', tier: null, maxSpaceBytes: price.bytes };
  }

  private async fromLifetimes(user: User, invoiceId: PaidInvoice['id']): Promise<PlanToApply | null> {
    const paidInvoices = await this.findPaidInvoices(user.customerId);

    if (!paidInvoices.some(({ id }) => id === invoiceId)) {
      throw new NotFoundError(`Paid invoice ${invoiceId} is not listed yet for user ${user.uuid}`);
    }

    const lifetimeInvoices = paidInvoices.filter(
      ({ planType, maxSpaceBytes }) => planType === 'one_time' && this.hasValidSpace(maxSpaceBytes),
    );
    const purchases = await this.withoutRefundsOrDisputes(lifetimeInvoices);
    const isPurchaseRevoked =
      lifetimeInvoices.some(({ id }) => id === invoiceId) && !purchases.some(({ id }) => id === invoiceId);

    if (isPurchaseRevoked) throw new RevokedPurchaseError(invoiceId);

    const userTiers = await this.tiersService.getTiersProductsByUserId(user.id).catch((error) => {
      if (error instanceof TierNotFoundError) return [];
      throw error;
    });
    const storedLifetimeTier = userTiers.find((tier) => tier.billingType === 'lifetime') ?? null;

    if (purchases.length === 0 && !storedLifetimeTier) return null;

    const purchasedTiers = await Promise.all(purchases.map(({ productId }) => this.findTier(productId, 'lifetime')));
    const purchasedSpaceBytes = purchases.reduce((total, { maxSpaceBytes }) => total + maxSpaceBytes, 0);

    return {
      billingType: 'lifetime',
      tier: this.highestTier([storedLifetimeTier, ...purchasedTiers]),
      // Passing FREE_PLAN_BYTES_SPACE as fallback so the user see 1GB instead of 0B if there are no space bytes defined for the purchased product/s
      maxSpaceBytes: purchasedSpaceBytes || FREE_PLAN_BYTES_SPACE,
    };
  }

  private async findPaidInvoices(customerId: User['customerId']): Promise<PaidInvoice[]> {
    const { email } = await this.stripeAdapter.getCustomer(customerId);
    const customerIds = await this.stripeAdapter.getCustomerIdsByEmail(email);
    const invoicesPerCustomer = await Promise.all(customerIds.map((id) => this.stripeAdapter.getPaidInvoices(id)));

    return invoicesPerCustomer.flat();
  }

  private async withoutRefundsOrDisputes(lifetimeInvoices: PaidInvoice[]): Promise<PaidInvoice[]> {
    const chargeStatuses = await Promise.all(
      lifetimeInvoices.map((invoice) => this.stripeAdapter.getChargeStatus(invoice)),
    );

    return lifetimeInvoices.filter((_, index) => !chargeStatuses[index]?.refunded && !chargeStatuses[index]?.disputed);
  }

  private async findTier(productId: string, billingType: Tier['billingType']): Promise<Tier | null> {
    return this.tiersService.getTierProductsByProductsId(productId, billingType).catch((error) => {
      if (error instanceof TierNotFoundError) return null;
      throw error;
    });
  }

  private hasValidSpace(maxSpaceBytes: number): boolean {
    return Number.isSafeInteger(maxSpaceBytes) && maxSpaceBytes > 0;
  }

  // TODO: improve the way we select the higher tier.
  // TIP: maybe a level field in tier object from 1 to N
  private highestTier(tiers: (Tier | null)[]): Tier | null {
    return tiers.reduce<Tier | null>((highest, tier) => {
      if (!tier) return highest;
      if (!highest) return tier;

      const tierSpace = tier.featuresPerService[Service.Drive].maxSpaceBytes;
      const highestSpace = highest.featuresPerService[Service.Drive].maxSpaceBytes;

      return tierSpace > highestSpace ? tier : highest;
    }, null);
  }
}
