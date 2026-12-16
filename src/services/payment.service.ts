import Stripe from 'stripe';
import dayjs from 'dayjs';

import { ProductsRepository } from '../core/users/ProductsRepository';
import { TiersRepository } from '../core/users/MongoDBTiersRepository';
import { UsersTiersRepository } from '../core/users/MongoDBUsersTiersRepository';
import { Tier } from '../core/users/Tier';
import { User, UserSubscription, UserType } from '../core/users/User';
import { BadRequestError, NotFoundError } from '../errors/Errors';
import {
  NotFoundSubscriptionError,
  InvalidSeatNumberError,
  IncompatibleSubscriptionTypesError,
  CustomerNotFoundError,
  MissingParametersError,
  PromoCodeIsNotValidError,
  ExistingSubscriptionError,
  CommitmentPlanChangeError,
  PlanChangePaymentDeclinedError,
  InvalidTaxIdError,
  PaymentMethodNotFoundError,
  ClientSecretNotFoundError,
  SubscriptionNotEligibleForEarlyChargeError,
} from '../errors/PaymentErrors';
import { normalizeForStripe } from '../utils/currency';
import { getPaymentMethodTypes } from '../utils/paymentMethods';
import { getInvoicePriceId, getInvoiceProductId } from '../utils/invoice';
import {
  getCouponAmountOff,
  getPercentDiscount,
  getPromotionCodeCoupon,
  getPromotionCodeCouponId,
} from '../utils/coupon';
import { LicenseCode } from '../core/users/LicenseCode';
import {
  CustomerId,
  CustomerEmail,
  ExtendedSubscription,
  PriceId,
  Subscription,
  SubscriptionId,
  Invoice,
  SetupIntent,
  PaymentMethod,
  CustomerSource,
  Customer as StripeCustomer,
} from '../types/stripe';
import { PaymentIntent, PromotionCode } from '../types/payment';
import { RenewalPeriod, PlanSubscription, SubscriptionCreated } from '../types/subscription';
import { StripeAdapter } from '../infrastructure/adapters/stripe.adapter';
import {
  CommitmentCancellationInfo,
  Subscription as SubscriptionEntity,
  SubscriptionStatus,
} from '../infrastructure/domain/entities/subscription';
import { SUBSCRIPTION_EARLY_CANCELLATION_KEY } from '../constants';
import { Price } from '../infrastructure/domain/entities/price';
import { calculateConsumerVatFromStandardRate, PriceTax } from '../core/taxes/VatRates';
import { ProductPrice, ProductPriceWithTaxes } from '../types/products';
import { StripeProvider } from '../app/integrations/stripe/provider';

interface TaxLocation {
  country: string;
  postalCode?: string | null;
}

const RENEWAL_PERIOD_BY_YEARS: Record<number, RenewalPeriod> = {
  1: RenewalPeriod.Annually,
  2: RenewalPeriod.Biennially,
  3: RenewalPeriod.Triennially,
};

export class PaymentService {
  constructor(
    private readonly provider: Stripe,
    private readonly productsRepository: ProductsRepository,
    private readonly stripeAdapter: StripeAdapter,
    // Needs to pass the repository as tiersService already has paymentService so we would create
    // a circular dependency... still needs a refactor both services.
    private readonly tiersRepository: TiersRepository,
    private readonly usersTiersRepository: UsersTiersRepository,
    private readonly stripe: StripeProvider,
  ) {}

  async getPrice(priceId: Price['id'], currency?: string): Promise<Price> {
    const price = await this.stripe.prices.getById(priceId, currency);
    return this.withTier(price);
  }

  async getPrices(currency: string): Promise<Price[]> {
    const prices = await this.stripe.prices.listAvailable(currency);
    return Promise.all(prices.map((price) => this.withTier(price)));
  }

  private async withTier(price: Price): Promise<Price> {
    const billingType = price.interval === 'lifetime' ? 'lifetime' : 'subscription';
    const tier = await this.tiersRepository.findByProductId({ productId: price.productId, billingType });

    return Price.toDomain({
      ...price.toJSON(),
      tierId: tier?.id ?? null,
      planName: tier ? (price.planName ?? null) : null,
    });
  }

  async getVatIdAndAttachTaxIdToCustomer(customerId: CustomerId, country?: string, companyVatId?: string) {
    if (!country || !companyVatId) return;

    const taxIdTypes = this.getVatIdFromCountry(country);

    for (const [index, taxIdType] of taxIdTypes.entries()) {
      try {
        await this.attachTaxIdToCustomer(customerId, companyVatId, taxIdType);
        return;
      } catch (err) {
        const isInvalidTaxId = (err as any)?.raw?.code === 'tax_id_invalid';
        if (!isInvalidTaxId) throw err;

        const isLastTaxIdType = index === taxIdTypes.length - 1;
        if (isLastTaxIdType) throw new InvalidTaxIdError();
      }
    }
  }

  public async checkIfCouponIsAplicable(customerId: CustomerId, promoCodeId: Stripe.PromotionCode['id']) {
    const userInvoices = await this.getInvoicesFromUser(customerId, {});
    const hasUserExistingInvoices = userInvoices.length > 0;
    const hasUserPaidInvoices = userInvoices.some((invoice) => invoice.status === 'paid');

    const promoCode = await this.provider.promotionCodes.retrieve(promoCodeId);
    const isPromoOnlyForFirstPurchase = promoCode.restrictions.first_time_transaction;

    if (hasUserExistingInvoices && hasUserPaidInvoices && isPromoOnlyForFirstPurchase) {
      throw new PromoCodeIsNotValidError(`Promo code ${promoCode.code} is not valid`);
    }

    return getPromotionCodeCouponId(promoCode);
  }

  private async checkIfUserAlreadyHasASubscription(customerId: CustomerId, product: Stripe.Product) {
    const userType = (!!product.metadata.type && product.metadata.type) ?? UserType.Individual;

    try {
      const customer = await this.getUserSubscription(customerId, userType as UserType);

      if (customer && customer.type === 'subscription') {
        throw new ExistingSubscriptionError('User already has an active subscription');
      }
    } catch (error) {
      if (!(error instanceof NotFoundSubscriptionError)) {
        throw error;
      }
    }
  }

  async getBusinessSubscriptionSeats(priceId: string) {
    const price = await this.provider.prices.retrieve(priceId);
    const minimumSeats = price.metadata.minimumSeats ?? 1;
    const maximumSeats = price.metadata.maximumSeats ?? 1;

    return {
      minimumSeats,
      maximumSeats,
    };
  }

  async createSubscription({
    customerId,
    priceId,
    currency,
    promoCodeId,
    trialEnd,
    metadata,
    additionalOptions,
  }: {
    customerId: string;
    priceId: string;
    currency?: string;
    promoCodeId?: string;
    trialEnd?: number;
    metadata?: Stripe.Metadata;
    additionalOptions?: Partial<Stripe.SubscriptionCreateParams>;
  }): Promise<SubscriptionCreated> {
    const currencyValue = currency ?? 'eur';
    let couponId;

    const price = await this.provider.prices.retrieve(priceId, {
      expand: ['product', 'currency_options'],
    });
    const product = price.product as Stripe.Product;
    const isBusinessProduct = !!product.metadata.type && product.metadata.type === UserType.Business;

    if (isBusinessProduct) throw new BadRequestError('Business plan is no longer available');

    const interval = price.recurring?.interval === 'year' ? 'year' : 'month';

    const subscriptionUnitAmount = price.currency_options?.[currencyValue]?.unit_amount ?? price.unit_amount;
    const subscriptionDecimalAmount =
      subscriptionUnitAmount !== null && subscriptionUnitAmount !== undefined
        ? subscriptionUnitAmount / 100
        : undefined;

    await this.checkIfUserAlreadyHasASubscription(customerId, product);

    if (promoCodeId) {
      couponId = await this.checkIfCouponIsAplicable(customerId, promoCodeId);
    }

    const subscription = await this.provider.subscriptions.create({
      customer: customerId,
      currency: currencyValue,
      billing_mode: { type: 'classic' },
      items: [
        {
          price: priceId,
        },
      ],
      discounts: [
        {
          coupon: couponId,
        },
      ],
      metadata,
      payment_behavior: 'default_incomplete',
      payment_settings: {
        payment_method_types: getPaymentMethodTypes(
          currencyValue,
          interval,
          subscriptionDecimalAmount,
        ) as Stripe.SubscriptionCreateParams.PaymentSettings.PaymentMethodType[],
        save_default_payment_method: 'on_subscription',
      },
      expand: ['latest_invoice.confirmation_secret', 'latest_invoice.payments', 'pending_setup_intent'],
      trial_end: trialEnd ? trialEnd : undefined,
      ...additionalOptions,
    });

    if (subscription.pending_setup_intent !== null) {
      return {
        type: 'setup',
        clientSecret: (subscription.pending_setup_intent as any).client_secret,
        subscriptionId: subscription.id,
      };
    } else {
      const latestInvoice = subscription.latest_invoice as Stripe.Invoice;
      const paymentIntent = latestInvoice.payments?.data[0]?.payment.payment_intent;

      return {
        type: 'payment',
        clientSecret: latestInvoice.confirmation_secret?.client_secret as string,
        subscriptionId: subscription.id,
        paymentIntentId: typeof paymentIntent === 'string' ? paymentIntent : paymentIntent?.id,
      };
    }
  }

  /**
   * Creates an invoice to purchase a one time plan.
   *
   * @param customerId - The ID of the customer who is purchasing the plan.
   * @param priceId - The ID of the price associated with the lifetime plan.
   * @param currency - The currency in which the purchase is made.
   * @param promoCodeId - (Optional) The promotion code applied to the purchase, if any.
   *
   * @returns {PaymentIntent} An object containing:
   * - `client_secret`: to be used with Stripe Elements,
   * - `invoice_id`: the ID of the created invoice,
   * - `invoice_status`: the current status of the invoice (e.g., `paid`, `open`, etc.).
   * - `type`: the type of payment intent (always `fiat`).
   */
  async createInvoice({
    customerId,
    priceId,
    currency,
    promoCodeId,
    gclid,
    additionalInvoiceOptions,
  }: {
    customerId: string;
    priceId: string;
    currency: string;
    promoCodeId?: string;
    gclid?: string;
    additionalInvoiceOptions?: Partial<Stripe.InvoiceCreateParams>;
  }): Promise<PaymentIntent> {
    let couponId: string | undefined = undefined;
    const normalizedCurrencyForStripe = normalizeForStripe(currency);
    const paymentMethodTypes = getPaymentMethodTypes(
      normalizedCurrencyForStripe,
      'lifetime',
    ) as Stripe.InvoiceCreateParams.PaymentSettings.PaymentMethodType[];

    const invoice = await this.provider.invoices.create({
      customer: customerId,
      currency: normalizedCurrencyForStripe,
      payment_settings: {
        payment_method_types: paymentMethodTypes,
      },
      ...additionalInvoiceOptions,
    });

    if (promoCodeId) {
      couponId = await this.checkIfCouponIsAplicable(customerId, promoCodeId);
    }

    const invoiceId = invoice.id;
    const invoiceItem = await this.provider.invoiceItems.create({
      customer: customerId,
      invoice: invoiceId,
      pricing: {
        price: priceId,
      },
      discounts: [
        {
          coupon: couponId,
        },
      ],
      metadata: gclid ? { gclid } : undefined,
    });

    if (!invoiceItem.pricing?.price_details?.price || !invoiceId) {
      throw new BadRequestError('Invoice item does not have a price.');
    }

    const invoiceToFinalize = await this.provider.invoices.retrieve(invoiceId);
    const allowedPaymentMethodTypes = getPaymentMethodTypes(
      normalizedCurrencyForStripe,
      'lifetime',
      invoiceToFinalize.total / 100,
    ) as Stripe.InvoiceUpdateParams.PaymentSettings.PaymentMethodType[];

    if (allowedPaymentMethodTypes.join() !== paymentMethodTypes.join()) {
      await this.provider.invoices.update(invoiceId, {
        payment_settings: {
          payment_method_types: allowedPaymentMethodTypes,
        },
      });
    }

    const finalizedInvoice = await this.provider.invoices.finalizeInvoice(invoiceId, {
      expand: ['payments', 'confirmation_secret'],
    });

    if (finalizedInvoice.status === 'paid') {
      return {
        clientSecret: '',
        id: '',
        type: 'fiat',
        invoiceStatus: finalizedInvoice.status,
      };
    }

    const clientSecret = finalizedInvoice.confirmation_secret?.client_secret;
    const paymentIntentId = finalizedInvoice.payments?.data[0].payment.payment_intent as string;

    if (!clientSecret) {
      throw new BadRequestError(
        `Invoice with Id ${invoiceId} for customer ${customerId} does not have a client secret.`,
      );
    }

    return {
      id: paymentIntentId ?? '',
      clientSecret,
      type: 'fiat',
    };
  }

  async subscribe(
    customerId: CustomerId,
    priceId: PriceId,
    licenseCode?: Pick<LicenseCode, 'code' | 'provider'>,
  ): Promise<{ maxSpaceBytes: number; recurring: boolean }> {
    const price = await this.provider.prices.retrieve(priceId);
    const isRecurring = price.type === 'recurring';

    if (isRecurring) {
      await this.provider.subscriptions.create({
        customer: customerId,
        billing_mode: { type: 'classic' },
        items: [
          {
            price: priceId,
          },
        ],
      });
    } else {
      const invoice = await this.provider.invoices.create({
        customer: customerId,
        auto_advance: false,
        pending_invoice_items_behavior: 'include',
        metadata: {
          'affiliate-code': licenseCode?.code ?? null,
          'affiliate-provider': licenseCode?.provider ?? null,
        },
      });

      await this.provider.invoiceItems.create({
        customer: customerId,
        pricing: { price: priceId },
        quantity: 0,
        description: licenseCode?.provider ? `Affiliate sale via ${licenseCode.provider}` : 'One-time charge',
        invoice: invoice.id,
      });

      await this.provider.invoices.pay(invoice.id, {
        paid_out_of_band: true,
      });
    }

    return { maxSpaceBytes: parseInt(price.metadata.maxSpaceBytes), recurring: isRecurring };
  }

  // !TODO: Move this into subscription entity and return a commitment object directly
  /**
   * Gets the annual commitment cancellation info
   * @param subscription - The subscription we want to get info for
   * @returns - The annual commitment cancellation info (remaining payments, amount per month, currency, cancel at)
   */
  getAnnualCommitmentCancellationInfo(subscription: SubscriptionEntity): CommitmentCancellationInfo {
    const subscriptionStartedAt = subscription.startDate;
    const createdAt = dayjs.unix(subscriptionStartedAt);
    const now = dayjs();

    const monthsElapsed = now.diff(createdAt, 'month');
    const monthsIntoPeriod = monthsElapsed % 12;
    const periodsElapsed = Math.floor(monthsElapsed / 12);

    const cancelAtDate = createdAt.add(periodsElapsed + 1, 'year');
    const cancelAt = cancelAtDate.unix();

    const isInFirstMonth = monthsElapsed === 0 && now.diff(createdAt, 'day') <= 30;

    const isElegibleForCancellation = isInFirstMonth || (monthsElapsed === 1 && !!subscription.isTrialing);
    const remainingMonths = monthsIntoPeriod === 0 ? 12 : 12 - monthsIntoPeriod;
    const cancellationDate = cancelAtDate.toISOString();

    return { remainingMonths, cancelAt, cancellationDate, isElegibleForCancellation };
  }

  async cancelSubscription(subscriptionId: SubscriptionId): Promise<void> {
    const subscription = await this.stripeAdapter.getSubscription(subscriptionId);
    const price = await this.stripe.prices.getById(subscription.priceId);
    const hasAnnualCommitment = price.isCommitmentPlan();
    const { isElegibleForCancellation, cancelAt } = this.getAnnualCommitmentCancellationInfo(subscription);

    if (hasAnnualCommitment && !isElegibleForCancellation) {
      await this.provider.subscriptions.update(subscriptionId, {
        cancel_at: cancelAt,
      });
      return;
    }

    await this.stripeAdapter.cancelSubscription(subscriptionId);
  }

  /**
   * Reverts a scheduled cancellation (cancel_at) so the subscription keeps renewing.
   */
  async reactivateSubscription(subscriptionId: SubscriptionId): Promise<void> {
    const subscription = await this.stripeAdapter.getSubscription(subscriptionId);

    if (!subscription.hasScheduledCancellation) {
      throw new BadRequestError('The subscription has no scheduled cancellation to revert');
    }

    await this.stripeAdapter.updateSubscription(subscriptionId, {
      cancel_at: '',
    });
  }

  private calculateRemainingSubscriptionAmount(price: Price, remainingMonths: number): number {
    const subscriptionAmount = price.amount;
    const remainingAmount = subscriptionAmount * remainingMonths;
    // Get the 50% of the remaining amount to charge
    const amountToCharge = remainingAmount / 2;
    return amountToCharge;
  }

  async createEarlyCancellationCharge(subscriptionEntity: SubscriptionEntity): Promise<{
    clientSecret?: string;
  }> {
    const customer = await this.stripeAdapter.getCustomer(subscriptionEntity.customer);
    const price = await this.stripe.prices.getById(subscriptionEntity.priceId);

    const { remainingMonths } = this.getAnnualCommitmentCancellationInfo(subscriptionEntity);
    if (remainingMonths === 1)
      throw new SubscriptionNotEligibleForEarlyChargeError('The subscription will end this month');

    const amountToCharge = this.calculateRemainingSubscriptionAmount(price, remainingMonths);

    const defaultPaymentMethod = subscriptionEntity.paymentMethod ?? customer.getDefaultPaymentMethod();

    if (!defaultPaymentMethod) {
      throw new PaymentMethodNotFoundError('The customer has no payment method to charge the remaining amount');
    }

    const shouldCalculateTaxes = await this.stripeAdapter.shouldCalculateTaxForCustomer(subscriptionEntity.customer);

    const invoice = await this.stripeAdapter.createInvoice({
      customer: subscriptionEntity.customer,
      auto_advance: false,
      metadata: {
        subscriptionId: subscriptionEntity.id,
        type: SUBSCRIPTION_EARLY_CANCELLATION_KEY,
      },
      default_payment_method: defaultPaymentMethod,
      pending_invoice_items_behavior: 'include',
      automatic_tax: {
        enabled: shouldCalculateTaxes,
      },
    });

    await this.stripeAdapter.addInvoiceItems(invoice.id, subscriptionEntity.customer, {
      description: 'Remaining subscription amount',
      amount: Math.round(amountToCharge),
      metadata: {
        price_id: subscriptionEntity.priceId,
      },
    });

    const finalizedInvoice = await this.stripeAdapter.finalizeInvoice(invoice.id);

    const clientSecretId = finalizedInvoice.clientSecretId;

    if (!clientSecretId) {
      throw new ClientSecretNotFoundError('The remaining subscription amount cannot be charged');
    }

    return {
      clientSecret: clientSecretId,
    };
  }

  async applyCancellationTrial(subscription: SubscriptionEntity): Promise<void> {
    const { isElegibleForCancellation } = this.getAnnualCommitmentCancellationInfo(subscription);
    if (!isElegibleForCancellation) throw new BadRequestError('The trial cannot be applied.');

    const trialEnd = dayjs.unix(subscription.currentPeriodEnd).add(1, 'month').unix();
    await this.stripeAdapter.updateSubscription(subscription.id, {
      trial_end: trialEnd,
      proration_behavior: 'none',
    });
  }

  async getActiveSubscriptions(customerId: CustomerId): Promise<ExtendedSubscription[]> {
    const res = await this.provider.subscriptions.list({
      customer: customerId,
      expand: ['data.default_payment_method', 'data.default_source', 'data.plan.product'],
    });

    const transformedData: ExtendedSubscription[] = res.data.map((subscription: Stripe.Subscription) => {
      const untypedSubscription = subscription as any;
      if ('plan' in untypedSubscription) {
        return {
          ...subscription,
          product: (untypedSubscription.plan as Stripe.Plan).product as Stripe.Product,
        };
      }
      return subscription;
    });

    const acceptedSubscriptionStatus: Stripe.Subscription['status'][] = ['active', 'past_due', 'trialing'];

    const userSubscription = transformedData.filter((subscription) =>
      acceptedSubscriptionStatus.includes(subscription.status),
    );

    return userSubscription;
  }

  async getSubscriptionById(subscriptionId: string) {
    return this.provider.subscriptions.retrieve(subscriptionId, {
      expand: ['plan.product'],
    });
  }

  /**
   * Function to update the subscription that contains the basic params
   *
   * @param customerId - The customer id
   * @param priceId - The price id
   * @param additionalOptions - Additional options to update the subscription (all the options from Stripe.SubscriptionUpdateParams)
   * @returns The updated subscription
   */
  async updateIndividualSub({
    customerId,
    priceId,
    additionalOptions,
  }: {
    customerId: CustomerId;
    priceId: PriceId;
    couponCode?: string;
    additionalOptions?: Partial<Stripe.SubscriptionUpdateParams>;
  }) {
    const individualActiveSubscription = await this.findIndividualActiveSubscription(customerId);
    this.assertPlanCanChange(individualActiveSubscription);

    const newPrice = await this.provider.prices.retrieve(priceId, {
      expand: ['product'],
    });
    const newProduct = newPrice.product as Stripe.Product;

    if (newProduct.metadata.type === UserType.Business) {
      throw new IncompatibleSubscriptionTypesError('The new price is not an individual price');
    }

    const updatedSubscription = await this.provider.subscriptions.update(individualActiveSubscription.id, {
      cancel_at_period_end: false,
      proration_behavior: 'none',
      items: [
        {
          id: individualActiveSubscription.items.data[0].id,
          price: priceId,
        },
      ],
      ...additionalOptions,
    });

    return updatedSubscription;
  }

  async updateBusinessSub({
    customerId,
    priceId,
    additionalOptions,
    seats,
  }: {
    customerId: CustomerId;
    priceId: PriceId;
    couponCode?: string;
    seats?: number;
    additionalOptions?: Partial<Stripe.SubscriptionUpdateParams>;
  }) {
    const businessActiveSubscription = await this.findBusinessActiveSubscription(customerId);
    const currentItem = businessActiveSubscription.items.data[0];

    const newPrice = await this.provider.prices.retrieve(priceId, {
      expand: ['product'],
    });
    const newProduct = newPrice.product as Stripe.Product;

    if (newProduct.metadata.type !== UserType.Business) {
      throw new IncompatibleSubscriptionTypesError('The new price is not a business price');
    }

    if ((currentItem.quantity ?? 1) > parseInt(newPrice.metadata.maximumSeats)) {
      throw new InvalidSeatNumberError('The new price does not allow the current amount of seats');
    }

    if ((currentItem.quantity ?? 1) < parseInt(newPrice.metadata.minimumSeats)) {
      throw new InvalidSeatNumberError('The new price does not allow the current amount of seats');
    }

    const updatedSubscription = await this.provider.subscriptions.update(businessActiveSubscription.id, {
      cancel_at_period_end: false,
      proration_behavior: additionalOptions?.proration_behavior ?? 'none',
      items: [
        {
          id: businessActiveSubscription.items.data[0].id,
          price: priceId,
          quantity: seats ?? currentItem.quantity,
        },
      ],
      ...additionalOptions,
    });

    return updatedSubscription;
  }

  /**
   * Function to update the subscription price (change the plan)
   * @param customerId - The customer id
   * @param priceId - The price id
   * @returns updated subscription
   */
  async updateSubscriptionPrice(
    { customerId, priceId }: { customerId: CustomerId; priceId: PriceId },
    userType: UserType = UserType.Individual,
  ) {
    const additionalOptions: Partial<Stripe.SubscriptionUpdateParams> = {
      billing_cycle_anchor: { type: 'now' },
      payment_behavior: 'pending_if_incomplete',
    };

    const updatedSubscription =
      userType === UserType.Individual
        ? await this.updateIndividualSub({ customerId, priceId, additionalOptions })
        : await this.updateBusinessSub({ customerId, priceId, additionalOptions });

    const latestInvoice = await this.provider.invoices.retrieve(updatedSubscription.latest_invoice as string, {
      expand: ['payments.data.payment.payment_intent'],
    });
    if (latestInvoice.status !== 'open') return { is3DSecureRequired: false, clientSecret: '' };

    const paymentIntent = latestInvoice.payments?.data[0]?.payment.payment_intent as Stripe.PaymentIntent | undefined;
    const is3DSecureRequired = paymentIntent?.status === 'requires_action';
    const clientSecret = paymentIntent?.client_secret;
    if (!is3DSecureRequired || !clientSecret) {
      throw new PlanChangePaymentDeclinedError(paymentIntent?.last_payment_error?.message);
    }

    return { is3DSecureRequired, clientSecret };
  }

  async updateSubscriptionPaymentMethod(
    customerId: CustomerId,
    paymentMethodId: PaymentMethod['id'],
    userType: UserType = UserType.Individual,
  ): Promise<Subscription> {
    const { id: subscriptionId } =
      userType === UserType.Business
        ? await this.findBusinessActiveSubscription(customerId)
        : await this.findIndividualActiveSubscription(customerId);

    if (!subscriptionId) throw new Error('Subscription not found');

    const { id, customer } = await this.provider.paymentMethods.attach(paymentMethodId, {
      customer: customerId,
    });

    if (!id || !customer) throw new Error('Payment method not attached');

    return this.provider.subscriptions.update(subscriptionId, {
      default_payment_method: id,
    });
  }

  async getCustomersByEmail(customerEmail: CustomerEmail): Promise<StripeCustomer[]> {
    const res = await this.provider.customers.list({ email: customerEmail as string });

    return res.data;
  }

  async getInvoicesFromUser(
    customerId: CustomerId,
    pagination: { limit?: number; startingAfter?: string },
    subscriptionId?: SubscriptionId,
    status?: Stripe.Invoice['status'],
  ): Promise<Invoice[]> {
    const res = await this.provider.invoices.list({
      customer: customerId,
      limit: pagination.limit,
      starting_after: pagination.startingAfter,
      subscription: subscriptionId,
      ...(status && { status }),
      expand: ['data.payments'],
    });

    return res.data;
  }

  async getPricesByIds(priceIds: Stripe.Price['id'][]): Promise<Map<Stripe.Price['id'], Stripe.Price>> {
    const uniquePriceIds = [...new Set(priceIds)];
    const prices: Stripe.Price[] = await Promise.all(
      uniquePriceIds.map((priceId) => this.provider.prices.retrieve(priceId)),
    );

    return new Map(prices.map((price) => [price.id, price]));
  }

  private invoiceType(priceMetadata: Stripe.Metadata | undefined, userType: UserType) {
    return userType === UserType.Business ? priceMetadata?.type === 'business' : priceMetadata?.type !== 'business';
  }

  async getDriveInvoices(
    customerId: CustomerId,
    pagination: { limit?: number; startingAfter?: string },
    userType: UserType = UserType.Individual,
    subscriptionId?: SubscriptionId,
  ) {
    const { limit, startingAfter } = pagination;

    const invoices = await this.getInvoicesFromUser(customerId, { limit, startingAfter }, subscriptionId, 'paid');
    const pricesById = await this.getPricesByIds(
      invoices.map(getInvoicePriceId).filter((priceId): priceId is string => !!priceId),
    );
    const getPriceMetadata = (invoice: Stripe.Invoice) => {
      const priceId = getInvoicePriceId(invoice);
      return priceId ? pricesById.get(priceId)?.metadata : undefined;
    };

    const invoicesMapped = invoices
      .filter((invoice) =>
        invoice.created &&
        invoice.invoice_pdf &&
        getPriceMetadata(invoice)?.maxSpaceBytes &&
        getPriceMetadata(invoice)?.type !== 'object-storage' &&
        subscriptionId
          ? true
          : this.invoiceType(getPriceMetadata(invoice), userType),
      )
      .map((invoice) => {
        return {
          id: invoice.id,
          created: invoice.created,
          pdf: invoice.invoice_pdf,
          bytesInPlan: getPriceMetadata(invoice)?.maxSpaceBytes,
          total: invoice.total,
          currency: invoice.currency,
          product: getInvoiceProductId(invoice),
        };
      });

    return invoicesMapped;
  }

  getSetupIntent(customerId: string, metadata: Stripe.MetadataParam): Promise<SetupIntent> {
    return this.provider.setupIntents.create({
      customer: customerId,
      usage: 'off_session',
      metadata,
    });
  }

  /*
   *  When a stripe subscription is going to be charged
   *  subscription.default_payment_method takes precedence over
   *  subscription.default_source that precedence over
   *  customer.invoice_settings.default_payment_method that precedence over
   *  customer.default_source
   */
  async getDefaultPaymentMethod(
    customerId: CustomerId,
    isLifetime?: boolean,
    userType: UserType = UserType.Individual,
  ): Promise<PaymentMethod | CustomerSource | null> {
    if (isLifetime && userType === UserType.Individual) {
      const { data: userPaymentMethod } = await this.provider.paymentMethods.list({
        customer: customerId,
      });

      if (userPaymentMethod.length === 0) return null;

      return userPaymentMethod[0];
    }

    let subscriptions = await this.getActiveSubscriptions(customerId);
    if (subscriptions.length === 0) return null;

    subscriptions =
      userType === UserType.Business
        ? subscriptions.filter((subs) => subs.product?.metadata?.type === UserType.Business)
        : subscriptions.filter((subs) => subs.product?.metadata?.type !== UserType.Business);

    const subscriptionWithDefaultPaymentMethod = subscriptions.find(
      (subscription) => subscription.default_payment_method,
    );
    if (subscriptionWithDefaultPaymentMethod)
      return subscriptionWithDefaultPaymentMethod.default_payment_method as PaymentMethod;

    const subscriptionWithDefaultSource = subscriptions.find((subscription) => subscription.default_source);
    if (subscriptionWithDefaultSource) return subscriptionWithDefaultSource.default_source as CustomerSource;
    const customer = await this.provider.customers.retrieve(customerId, {
      expand: ['default_source', 'invoice_settings.default_payment_method'],
    });

    if (customer.deleted) return null;

    return (
      (customer.invoice_settings.default_payment_method as PaymentMethod) ?? (customer.default_source as CustomerSource)
    );
  }

  async getUserPlan(user: User, userType: UserType, hasRedeemedCancellationTrial?: boolean): Promise<UserSubscription> {
    const isIndividual = userType === UserType.Individual;

    if (user.lifetime && isIndividual) {
      const userTiers = await this.getUserTiers(user.id);
      const lifetimeTier = userTiers.find((tier) => tier.billingType === 'lifetime');

      return { type: 'lifetime', productId: lifetimeTier?.productId, tierId: lifetimeTier?.id ?? null };
    }

    const subscription = await this.getUserSubscription(user.customerId, userType, hasRedeemedCancellationTrial);

    if (subscription.type !== 'subscription' || !isIndividual) {
      return subscription;
    }

    const userTiers = await this.getUserTiers(user.id);
    const subscribedProductTier = userTiers.find(
      (tier) => tier.billingType === 'subscription' && tier.productId === subscription.productId,
    );

    return { ...subscription, tierId: subscribedProductTier?.id ?? null };
  }

  private async getUserTiers(userId: User['id']): Promise<Tier[]> {
    const userTiers = await this.usersTiersRepository.findTierIdByUserId(userId);
    const tiers = await Promise.all(userTiers.map(({ tierId }) => this.tiersRepository.findByTierId(tierId)));

    return tiers.filter((tier): tier is Tier => tier !== null);
  }

  async getUserSubscription(
    customerId: CustomerId,
    userType?: UserType,
    hasRedeemedCancellationTrial?: boolean,
  ): Promise<UserSubscription> {
    let subscription: any;
    try {
      if (userType === UserType.ObjectStorage) {
        subscription = await this.findObjectStorageActiveSubscription(customerId);
      } else if (userType === UserType.Business) {
        subscription = await this.findBusinessActiveSubscription(customerId);
      } else {
        subscription = await this.findIndividualActiveSubscription(customerId);
      }
    } catch (err) {
      if (err instanceof NotFoundSubscriptionError) {
        return { type: 'free' };
      } else {
        throw err;
      }
    }

    const upcomingInvoice = await this.provider.invoices.createPreview({
      customer: customerId,
      subscription: subscription.id,
    });

    const storageLimit =
      Number(
        subscription.plan.product.metadata.size_bytes ||
          subscription.plan.product.metadata.maxSpaceBytes ||
          subscription.plan.metadata.size_bytes ||
          subscription.plan.metadata.maxSpaceBytes,
      ) || 0;
    const item = subscription.items.data[0] as Stripe.SubscriptionItem;
    const { price } = item;
    const hasAnnualCommitment = this.hasAnnualCommitment(price);
    const itemInterval = hasAnnualCommitment ? 'year' : (price.recurring?.interval as 'year' | 'month');
    const intervalCount = hasAnnualCommitment ? 1 : (price.recurring?.interval_count ?? 1);
    const subscriptionEntity = this.mapToSubscriptionEntity(subscription);
    const commitment = hasAnnualCommitment ? this.getAnnualCommitmentCancellationInfo(subscriptionEntity) : null;
    const enabledTaxes =
      upcomingInvoice.total_excluding_tax !== null && upcomingInvoice.total > upcomingInvoice.total_excluding_tax;

    let earlyCancellationFee: number | undefined;
    if (hasAnnualCommitment) {
      const priceEntity = await this.stripe.prices.getById(subscriptionEntity.priceId);
      earlyCancellationFee =
        this.calculateRemainingSubscriptionAmount(priceEntity, commitment?.remainingMonths || 0) * 0.01;
    }

    const plan: PlanSubscription = {
      status: subscription.status,
      planId: subscription.plan.id,
      productId: subscription.plan.product.id,
      name: subscription.plan.product.name,
      simpleName: subscription.plan.product.metadata.simple_name,
      type: subscription.plan.product.metadata.type || UserType.Individual,
      price: subscription.plan.amount * 0.01,
      monthlyPrice: this.getMonthlyAmount(
        subscription.plan.amount * 0.01,
        subscription.plan.interval_count,
        subscription.plan.interval,
      ),
      currency: subscription.plan.currency,
      isTeam: !!subscription.plan.product.metadata.is_teams,
      paymentInterval: subscription.plan.nickname,
      isLifetime: false,
      renewalPeriod: this.getRenewalPeriod(itemInterval, intervalCount),
      commitment: {
        enabled: hasAnnualCommitment,
        remainingMonths: commitment?.remainingMonths,
        cancellationDate: commitment?.cancellationDate,
        isElegibleForCancellation: commitment?.isElegibleForCancellation,
        earlyCancellationFee,
      },
      cancellationTrial: {
        redeemed: hasRedeemedCancellationTrial ?? false,
      },
      tax: {
        enabled: enabledTaxes,
      },
      cancellation: {
        scheduled: !!subscription.cancel_at,
        cancelAt: subscription.cancel_at ?? undefined,
      },
      storageLimit: storageLimit,
      amountOfSeats: item.quantity || 1,
      seats: {
        minimumSeats: Number(item.price.metadata.minimumSeats) ?? 3,
        maximumSeats: Number(item.price.metadata.maximumSeats) ?? 10,
      },
    };

    return {
      type: 'subscription',
      subscriptionId: subscription.id,
      amount: price.unit_amount!,
      currency: price.currency,
      interval: itemInterval,
      intervalCount,
      nextPayment: subscription.items.data[0].current_period_end,
      amountAfterCoupon: upcomingInvoice.total,
      priceId: price.id,
      productId: price?.product as string,
      userType,
      plan,
    };
  }

  // TODO: remove postal code as it is no longer needed
  async calculatePriceTax(
    amount: number,
    customerId?: string,
    postalCode?: string,
    country?: string,
  ): Promise<PriceTax | undefined> {
    const location = await this.getConsumerTaxLocation(customerId, postalCode, country);

    return location && calculateConsumerVatFromStandardRate(amount, location.country, location.postalCode);
  }

  async getPricesWithTaxes({
    productId,
    prices,
    promoCodeName,
    customerId,
    country,
  }: {
    productId: string;
    prices: ProductPrice[];
    promoCodeName?: string;
    customerId?: string;
    country?: string;
  }): Promise<ProductPriceWithTaxes[]> {
    const promotion = promoCodeName ? await this.getProductPromotion(productId, promoCodeName) : undefined;
    const location = await this.getConsumerTaxLocation(customerId, undefined, country);
    const taxLocation = location && this.stripeAdapter.shouldCalculateTax(location.country) ? location : undefined;

    return prices.map((price) => {
      if (price.amount === undefined) return { ...price, tax: 0 };

      const amount = Math.round(price.amount * 100);
      const discount = promotion ? this.getCouponDiscount(promotion, amount, price.currency) : 0;
      const discountedAmount = Math.max(0, amount - discount);
      const priceTax =
        taxLocation &&
        calculateConsumerVatFromStandardRate(discountedAmount, taxLocation.country, taxLocation.postalCode);
      const taxAmount = priceTax?.taxAmount ?? 0;

      return { ...price, tax: taxAmount / 100, amountWithTax: (discountedAmount + taxAmount) / 100 };
    });
  }

  private async getConsumerTaxLocation(
    customerId?: string,
    postalCode?: string,
    country?: string,
  ): Promise<TaxLocation | undefined> {
    if (!customerId) {
      return country ? { country, postalCode } : undefined;
    }

    const customer = await this.provider.customers.retrieve(customerId, { expand: ['tax_ids'] }).catch((error) => {
      const isUnknownCustomer =
        error instanceof Stripe.errors.StripeInvalidRequestError && error.code === 'resource_missing';
      if (isUnknownCustomer) return undefined;

      throw error;
    });

    if (!customer) return country ? { country, postalCode } : undefined;

    const isTaxableConsumer = !customer.deleted && customer.tax_exempt === 'none' && !customer.tax_ids?.data.length;

    if (!isTaxableConsumer || !customer.address?.country) return undefined;

    return { country: customer.address.country, postalCode: customer.address.postal_code };
  }

  /**
   * This function is used to get the promotion code object from Stripe.
   * @param promoCodeName - The name of the promotion code
   * @returns The ACTIVE promotion code object
   */
  async getPromoCode({
    promoCodeName,
    couponId,
  }: {
    promoCodeName?: Stripe.PromotionCode['code'];
    couponId?: string;
  }): Promise<Stripe.PromotionCode> {
    const { data: promotionCodes } = await this.provider.promotionCodes.list({
      active: true,
      code: promoCodeName,
      coupon: couponId,
      expand: ['data.promotion.coupon.applies_to', 'data.promotion.coupon.currency_options'],
    });

    if (!promotionCodes || promotionCodes.length === 0) {
      throw new NotFoundError(`The promotion code ${promoCodeName} does not exist`);
    }

    const [lastActiveCoupon] = promotionCodes;
    if (!lastActiveCoupon?.active) {
      throw new NotFoundError(`The promotion code ${promoCodeName} is not active`);
    }

    return lastActiveCoupon;
  }

  /**
   * This function is used to get some information about the promotion code using the code of the Promotion code.
   * @param product - The id of the product we want to apply the promo code
   * @param promoCodeName - The name of the promotion code
   * @returns The promotion code object
   */
  async getPromoCodeByName(
    product: string,
    promoCodeName: Stripe.PromotionCode['code'],
    currency: string,
  ): Promise<PromotionCode> {
    const promotion = await this.getProductPromotion(product, promoCodeName);

    return {
      promoCodeName,
      codeId: promotion.promoCode.id,
      amountOff: this.getCouponAmountOffFor(promotion, currency),
      percentOff: promotion.coupon.percent_off,
    };
  }

  private async getProductPromotion(
    product: string,
    promoCodeName: Stripe.PromotionCode['code'],
  ): Promise<{ promoCode: Stripe.PromotionCode; coupon: Stripe.Coupon }> {
    const promoCode = await this.getPromoCode({ promoCodeName });
    const coupon = getPromotionCodeCoupon(promoCode);

    const promoCodeIsAppliedTo = coupon.applies_to?.products;

    const isProductAllowed = promoCodeIsAppliedTo?.find((productId) => productId === product);

    if (promoCodeIsAppliedTo && !isProductAllowed) {
      throw new BadRequestError(`Promo code ${promoCodeName} is not valid`);
    }

    return { promoCode, coupon };
  }

  private getCouponAmountOffFor(
    { promoCode, coupon }: { promoCode: Stripe.PromotionCode; coupon: Stripe.Coupon },
    currency: string,
  ): Stripe.Coupon['amount_off'] {
    const amountOff = getCouponAmountOff(coupon, currency);
    if (amountOff === undefined) {
      throw new BadRequestError(`Promo code ${promoCode.code} is not valid for ${currency}`);
    }

    return amountOff;
  }

  private getCouponDiscount(
    promotion: { promoCode: Stripe.PromotionCode; coupon: Stripe.Coupon },
    amount: number,
    currency: string,
  ): number {
    const amountOff = this.getCouponAmountOffFor(promotion, currency);
    if (amountOff !== null) return amountOff;

    return promotion.coupon.percent_off ? getPercentDiscount(amount, promotion.coupon.percent_off) : 0;
  }

  async getPromotionCodeByName(priceId: string, promoCodeName: Stripe.PromotionCode['code']): Promise<PromotionCode> {
    if (!promoCodeName || !priceId) {
      throw new MissingParametersError(['promoCode', 'priceId']);
    }

    const promoCode = await this.getPromoCode({ promoCodeName });
    const coupon = getPromotionCodeCoupon(promoCode);

    const product = await this.provider.prices.retrieve(priceId);

    const promoCodeIsAppliedTo = coupon.applies_to?.products;

    const isProductAllowed =
      promoCodeIsAppliedTo && promoCodeIsAppliedTo.find((productId) => productId === (product.product as string));

    if (promoCodeIsAppliedTo && !isProductAllowed) {
      throw new PromoCodeIsNotValidError(`Promo code ${promoCodeName} is not valid`);
    }

    return {
      promoCodeName,
      codeId: promoCode.id,
      amountOff: coupon.amount_off,
      percentOff: coupon.percent_off,
    };
  }

  async getInvoiceLineItems(invoiceId: string) {
    return this.provider.invoices.listLineItems(invoiceId, {
      expand: ['data.pricing.price_details.price', 'data.discounts'],
    });
  }

  async getInvoice(invoiceId: string): Promise<Stripe.Invoice> {
    return this.provider.invoices.retrieve(invoiceId, { expand: ['discounts'] });
  }

  async getInvoiceIdFromCharge(charge: Stripe.Charge): Promise<Stripe.Invoice['id'] | undefined> {
    const paymentIntentId =
      typeof charge.payment_intent === 'string' ? charge.payment_intent : charge.payment_intent?.id;
    if (!paymentIntentId) return undefined;

    const { data: invoicePayments } = await this.provider.invoicePayments.list({
      payment: { type: 'payment_intent', payment_intent: paymentIntentId },
    });
    const invoice = invoicePayments[0]?.invoice;

    return typeof invoice === 'string' ? invoice : invoice?.id;
  }

  getProduct(productId: Stripe.Product['id']) {
    return this.provider.products.retrieve(productId);
  }

  async getCustomerIdByEmail(email: string) {
    const { data: customer } = await this.provider.customers.search({
      query: `email:'${email}'`,
    });
    const userExists = !!customer.length;

    if (!userExists) {
      throw new CustomerNotFoundError(email);
    }

    const customerId = customer[0].id;

    return {
      id: customerId,
    };
  }

  /**
   * Temporal, we need to extract this to the adapter and start using the Subscription entity everywhere.
   * But we added this map so we can start using the Entity in existing code for now to avoid breaking changes or
   * big-bang Refactors
   *
   */
  private mapToSubscriptionEntity(subscription: ExtendedSubscription): SubscriptionEntity {
    return SubscriptionEntity.toDomain({
      id: subscription.id,
      customer: subscription.customer as string,
      status: subscription.status as SubscriptionStatus,
      metadata: subscription.metadata,
      startDate: subscription.start_date,
      priceId: subscription.items.data[0].price.id,
      currentPeriodEnd: subscription.items.data[0].current_period_end,
      paymentMethod:
        typeof subscription.default_payment_method === 'string'
          ? subscription.default_payment_method
          : subscription.default_payment_method?.id,
      trialEnd: subscription.trial_end ?? undefined,
    });
  }

  async getActiveSubscriptionEntity(
    customerId: CustomerId,
    userType: UserType = UserType.Individual,
  ): Promise<SubscriptionEntity> {
    let subscription: ExtendedSubscription;
    if (userType === UserType.ObjectStorage) {
      subscription = await this.findObjectStorageActiveSubscription(customerId);
    } else if (userType === UserType.Business) {
      subscription = await this.findBusinessActiveSubscription(customerId);
    } else {
      subscription = await this.findIndividualActiveSubscription(customerId);
    }

    return this.mapToSubscriptionEntity(subscription);
  }

  private async findIndividualActiveSubscription(customerId: CustomerId): Promise<Subscription> {
    const activeSubscriptions = await this.getActiveSubscriptions(customerId);

    const individualActiveSubscription = activeSubscriptions.find((subscription) => {
      const isNotBusiness = subscription.product?.metadata?.type !== 'business';
      const isNotObjectStorage = subscription.product?.metadata?.type !== 'object-storage';

      return isNotBusiness && isNotObjectStorage;
    });
    if (!individualActiveSubscription) {
      throw new NotFoundSubscriptionError('There is no individual subscription to update');
    }

    return individualActiveSubscription;
  }

  private async findBusinessActiveSubscription(customerId: CustomerId): Promise<Subscription> {
    const products = await this.productsRepository.findByType(UserType.Business);
    const businessProductIds = products.map((product) => product.paymentGatewayId);

    const activeSubscriptions = await this.getActiveSubscriptions(customerId);

    const businessSubscription = activeSubscriptions.find((subscription) =>
      businessProductIds.includes(subscription.items.data[0].price.product.toString()),
    );
    if (!businessSubscription) {
      throw new NotFoundSubscriptionError('There is no business subscription to update');
    }

    return businessSubscription;
  }

  private async findObjectStorageActiveSubscription(customerId: CustomerId): Promise<Subscription> {
    const activeSubscriptions = await this.getActiveSubscriptions(customerId);
    const objStorageSubscription = activeSubscriptions.find(
      (subscription) => (subscription as any).plan.product.metadata.type === UserType.ObjectStorage,
    );

    if (!objStorageSubscription) {
      throw new NotFoundSubscriptionError('There is no object storage subscription');
    }

    return objStorageSubscription;
  }

  private getMonthCount(intervalCount: number, timeInterval: string): number {
    const byTimeIntervalCalculator: any = {
      month: (): number => intervalCount,
      year: (): number => intervalCount * 12,
    };

    return byTimeIntervalCalculator[timeInterval]();
  }

  private getMonthlyAmount(totalPrice: number, intervalCount: number, timeInterval: string): number {
    const monthCount = this.getMonthCount(intervalCount, timeInterval);
    const monthlyPrice = totalPrice / monthCount;

    return monthlyPrice;
  }

  private getRenewalPeriod(interval: 'year' | 'month', intervalCount: number): RenewalPeriod {
    if (interval === 'month') return RenewalPeriod.Monthly;

    return RENEWAL_PERIOD_BY_YEARS[intervalCount] ?? RenewalPeriod.Annually;
  }

  /**
   * @description Creates a payment intent for a given customer, specifying the amount and currency.
   * @param customerId - The Stripe customer ID for whom the payment intent will be created.
   * @param currency - The currency in which the payment will be made (e.g., 'usd', 'eur').
   * @param amount - The total amount to charge, in the smallest currency unit (in cents).
   * @param additionalOptions - Optional additional parameters to customize the payment intent.
   * @returns The payment intent object.
   */
  async paymentIntent(
    customerId: string,
    currency: string,
    amount: number,
    additionalOptions?: Partial<Stripe.PaymentIntentCreateParams>,
  ) {
    return this.provider.paymentIntents.create({
      customer: customerId,
      currency,
      amount,
      ...additionalOptions,
    });
  }

  async retrieveCustomerChargeByChargeId(chargeId: Stripe.Charge['id']): Promise<Stripe.Charge> {
    return this.provider.charges.retrieve(chargeId);
  }

  async getPaymentIntent(paymentIntentId: Stripe.PaymentIntent['id']): Promise<Stripe.PaymentIntent> {
    return this.provider.paymentIntents.retrieve(paymentIntentId);
  }

  getVatIdFromCountry(country: string): Stripe.TaxIdCreateParams.Type[] {
    const map: Record<string, Stripe.TaxIdCreateParams.Type[]> = {
      AD: ['ad_nrt'],
      AE: ['ae_trn'],
      AR: ['ar_cuit'],
      AU: ['au_abn', 'au_arn'],
      AT: ['eu_vat'],
      BG: ['eu_vat', 'bg_uic'],
      BH: ['bh_vat'],
      BE: ['eu_vat'],
      BO: ['bo_tin'],
      BR: ['br_cnpj', 'br_cpf'],
      CA: ['ca_bn', 'ca_gst_hst', 'ca_pst_bc', 'ca_pst_mb', 'ca_pst_sk', 'ca_qst'],
      CH: ['ch_vat'],
      CL: ['cl_tin'],
      CN: ['cn_tin'],
      CO: ['co_nit'],
      CR: ['cr_tin'],
      CY: ['eu_vat'],
      CZ: ['eu_vat'],
      DE: ['eu_vat'],
      DK: ['eu_vat'],
      DO: ['do_rcn'],
      EC: ['ec_ruc'],
      EG: ['eg_tin'],
      EE: ['eu_vat'],
      ES: ['eu_vat', 'es_cif'],
      EU: ['eu_vat', 'eu_oss_vat'],
      FI: ['eu_vat'],
      FR: ['eu_vat'],
      GE: ['ge_vat'],
      GR: ['eu_vat'],
      HK: ['hk_br'],
      HR: ['eu_vat'],
      HU: ['eu_vat', 'hu_tin'],
      ID: ['id_npwp'],
      IE: ['eu_vat'],
      IL: ['il_vat'],
      IN: ['in_gst'],
      IS: ['is_vat'],
      IT: ['eu_vat'],
      JP: ['jp_cn', 'jp_rn', 'jp_trn'],
      KE: ['ke_pin'],
      KR: ['kr_brn'],
      KZ: ['kz_bin'],
      LI: ['li_uid'],
      LT: ['eu_vat'],
      LU: ['eu_vat'],
      LV: ['eu_vat'],
      MX: ['mx_rfc'],
      MY: ['my_frp', 'my_itn', 'my_sst'],
      NG: ['ng_tin'],
      NL: ['eu_vat'],
      NO: ['no_vat', 'no_voec'],
      NZ: ['nz_gst'],
      OM: ['om_vat'],
      PE: ['pe_ruc'],
      PH: ['ph_tin'],
      PL: ['eu_vat'],
      PT: ['eu_vat'],
      RO: ['eu_vat', 'ro_tin'],
      RS: ['rs_pib'],
      RU: ['ru_inn', 'ru_kpp'],
      SA: ['sa_vat'],
      SG: ['sg_gst', 'sg_uen'],
      SI: ['eu_vat', 'si_tin'],
      SV: ['sv_nit'],
      SE: ['eu_vat'],
      TH: ['th_vat'],
      TR: ['tr_tin'],
      TW: ['tw_vat'],
      UA: ['ua_vat'],
      US: ['us_ein'],
      UY: ['uy_ruc'],
      VE: ['ve_rif'],
      VN: ['vn_tin'],
      ZA: ['za_vat'],
    };

    return map[country];
  }

  async attachTaxIdToCustomer(customerId: CustomerId, value: string, type: Stripe.TaxIdCreateParams.Type) {
    const customerTaxIds = await this.provider.customers.listTaxIds(customerId, {});
    const hasTaxIds = customerTaxIds.data.length > 0;

    if (hasTaxIds) {
      const isTaxIdAlreadyAttached = customerTaxIds.data.find((taxId) => taxId.value === value);

      if (isTaxIdAlreadyAttached) return;
    }

    await this.provider.customers.createTaxId(customerId, {
      type,
      value,
    });
  }

  async hasLockedAnnualCommitment(customerId: CustomerId): Promise<boolean> {
    const subscription = await this.findIndividualActiveSubscription(customerId).catch((error) => {
      if (error instanceof NotFoundSubscriptionError) return null;
      throw error;
    });

    return subscription !== null && this.isLockedByAnnualCommitment(subscription);
  }

  private assertPlanCanChange(subscription: Subscription): void {
    if (this.isLockedByAnnualCommitment(subscription)) throw new CommitmentPlanChangeError();
  }

  private isLockedByAnnualCommitment(subscription: Subscription): boolean {
    if (!this.hasAnnualCommitment(subscription.items.data[0].price)) return false;

    const { isElegibleForCancellation } = this.getAnnualCommitmentCancellationInfo(
      this.mapToSubscriptionEntity(subscription),
    );
    return !isElegibleForCancellation;
  }

  private hasAnnualCommitment(price: Stripe.Price): boolean {
    return price?.metadata.annualCommitment === 'true';
  }
}
