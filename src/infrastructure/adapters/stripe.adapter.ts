import Stripe from 'stripe';
import { ProductPrice } from '../../types/products';

import { InvalidConfirmationTokenError, UserNotFoundError } from '../../errors/PaymentErrors';
import { Customer, CreateCustomerParams, UpdateCustomerParams } from '../domain/entities/customer';
import { PaymentMethod } from '../domain/entities/paymentMethod';

import { UserType } from '../../core/users/User';
import { Price, PriceInterval } from '../domain/entities/price';
import { Subscription, SubscriptionStatus } from '../domain/entities/subscription';
import { Invoice, InvoiceStatus } from '../domain/entities/invoice';
import { InvoiceItems } from '../domain/entities/invoiceItems';
import { EU_COUNTRIES } from '../../constants';
import { ConfirmationToken } from '../domain/entities/confirmationToken';
import { ChargeStatus, PaidInvoice, PriceStorage } from '../domain/types';
import { getInvoicePriceId, getInvoiceProductId } from '../../utils/invoice';

const STRIPE_PAGE_SIZE = 100;
const MAX_AUTO_PAGED_ITEMS = 10_000;

export class StripeAdapter {
  public taxRegistrations = new Set<string>();

  constructor(private readonly provider: Stripe) {}

  async syncTaxRegistrations(): Promise<void> {
    const registrations = new Set<string>();

    for await (const registration of this.provider.tax.registrations.list({ status: 'active' })) {
      if (registration.country) {
        registrations.add(registration.country.toUpperCase());
      }

      if (this.isOssUnionRegistration(registration)) {
        EU_COUNTRIES.forEach((country) => registrations.add(country));
      }
    }

    this.taxRegistrations = registrations;
  }

  private isOssUnionRegistration(registration: Stripe.Tax.Registration): boolean {
    return Object.values(registration.country_options ?? {}).some(
      (option) => (option as { type?: string })?.type === 'oss_union',
    );
  }

  // TODO: extract all tax calculation outside this adapter
  shouldCalculateTax(country?: string | null): boolean {
    if (!country) return false;

    return this.taxRegistrations.has(country.toUpperCase());
  }

  async shouldCalculateTaxForCustomer(customerId: Customer['id']): Promise<boolean> {
    const customer = await this.getCustomer(customerId);

    return this.shouldCalculateTax(customer.getAddress()?.country);
  }

  async createCustomer(params: Partial<CreateCustomerParams>): Promise<Customer> {
    const stripeCustomer = await this.provider.customers.create(this.toStripeCustomerParams(params));

    return Customer.toDomain(stripeCustomer);
  }

  async updateCustomer(customerId: Customer['id'], params: Partial<UpdateCustomerParams>): Promise<Customer> {
    const updatedCustomer = await this.provider.customers.update(customerId, this.toStripeCustomerParams(params));

    return Customer.toDomain(updatedCustomer);
  }

  async getCustomer(customerId: Customer['id']): Promise<Customer> {
    const stripeCustomer = await this.provider.customers.retrieve(customerId);

    if (stripeCustomer.deleted) {
      throw new UserNotFoundError();
    }

    return Customer.toDomain(stripeCustomer);
  }

  async searchCustomer(email: Customer['email']): Promise<Customer[]> {
    const customers = await this.provider.customers.search({
      query: `email:'${email}'`,
      expand: ['total_count'],
    });

    if (customers?.total_count === 0) {
      throw new UserNotFoundError();
    }

    return customers.data.map((customer) => Customer.toDomain(customer));
  }

  async getCustomerIdsByEmail(email: Customer['email']): Promise<Customer['id'][]> {
    const customers = await this.provider.customers
      .list({ email, limit: STRIPE_PAGE_SIZE })
      .autoPagingToArray({ limit: MAX_AUTO_PAGED_ITEMS });

    return customers.map(({ id }) => id);
  }

  async getPaidInvoices(customerId: Customer['id']): Promise<PaidInvoice[]> {
    const invoices = await this.provider.invoices
      .list({ customer: customerId, status: 'paid', limit: STRIPE_PAGE_SIZE, expand: ['data.payments'] })
      .autoPagingToArray({ limit: MAX_AUTO_PAGED_ITEMS });
    const priceIds = [...new Set(invoices.map(getInvoicePriceId).filter((priceId) => priceId !== undefined))];
    const prices = await Promise.all(priceIds.map((priceId) => this.provider.prices.retrieve(priceId)));
    const priceMetadataById = new Map(prices.map((price) => [price.id, price.metadata]));

    return invoices.flatMap((invoice) => {
      const priceId = getInvoicePriceId(invoice);
      const productId = getInvoiceProductId(invoice);

      if (!priceId || !productId) return [];

      const metadata = priceMetadataById.get(priceId);
      const payment = invoice.payments?.data.find((invoicePayment) => invoicePayment.status === 'paid')?.payment;
      const paymentCharge = typeof payment?.charge === 'string' ? payment.charge : payment?.charge?.id;
      const paymentIntentId =
        typeof payment?.payment_intent === 'string' ? payment.payment_intent : payment?.payment_intent?.id;

      const paidThroughStripe = !!paymentCharge || !!paymentIntentId;

      return [
        {
          id: invoice.id,
          productId,
          planType: metadata?.planType?.trim(),
          maxSpaceBytes: Number(metadata?.maxSpaceBytes),
          chargeId: paidThroughStripe ? (invoice.metadata?.chargeId ?? paymentCharge) : undefined,
          paymentIntentId,
        },
      ];
    });
  }

  async getPriceStorage(priceId: Price['id']): Promise<PriceStorage> {
    const price = await this.provider.prices.retrieve(priceId);

    return {
      productId: typeof price.product === 'string' ? price.product : price.product.id,
      maxSpaceBytes: Number(price.metadata?.maxSpaceBytes),
    };
  }

  async getChargeStatus({
    chargeId,
    paymentIntentId,
  }: Pick<PaidInvoice, 'chargeId' | 'paymentIntentId'>): Promise<ChargeStatus | null> {
    const resolvedChargeId = chargeId ?? (paymentIntentId && (await this.getLatestChargeId(paymentIntentId)));

    if (!resolvedChargeId) return null;

    const { refunded, disputed } = await this.provider.charges.retrieve(resolvedChargeId);

    return { refunded, disputed };
  }

  async getConfirmationToken(confirmationTokenId: ConfirmationToken['id']): Promise<ConfirmationToken> {
    try {
      const confirmationToken = await this.provider.confirmationTokens.retrieve(confirmationTokenId);

      return ConfirmationToken.toDomain(confirmationToken);
    } catch (error) {
      if (error instanceof Stripe.errors.StripeInvalidRequestError) {
        throw new InvalidConfirmationTokenError();
      }
      throw error;
    }
  }

  async retrievePaymentMethod(paymentMethodId: PaymentMethod['id']): Promise<PaymentMethod> {
    const paymentMethods = await this.provider.paymentMethods.retrieve(paymentMethodId, {});
    return PaymentMethod.toDomain(paymentMethods);
  }

  async getProducts(type?: UserType, preview = false) {
    const visibilityKey = preview ? 'show_preview' : 'show';
    const typeFilter = type ? ` AND metadata['type']:'${type}'` : '';
    const query = `active:'true' AND metadata['${visibilityKey}']:'1'${typeFilter}`;

    const products = await this.provider.products.search({
      query,
      limit: 20,
    });

    return products.data;
  }

  /**
   * Returns the prices shown to customers for a product: only the prices marked to be shown, and only while the
   * product itself is active and shown. A hidden or archived product has no prices to show.
   * In preview, `show_preview` marks what is shown instead of `show`, to try a catalog before releasing it.
   */
  async getPricesByProductId(productId: string, currency: string = 'eur', preview = false): Promise<ProductPrice[]> {
    const visibilityKey = preview ? 'show_preview' : 'show';
    const prices = await this.provider.prices
      .list({
        product: productId,
        active: true,
        expand: ['data.currency_options', 'data.product'],
        limit: 100,
      })
      .catch((error) => {
        const isUnknownProduct =
          error instanceof Stripe.errors.StripeInvalidRequestError &&
          error.code === 'resource_missing' &&
          error.param === 'product';
        if (isUnknownProduct) return { data: [] as Stripe.Price[] };
        throw error;
      });

    const shownPrices = prices.data.filter((price) => {
      const product = price.product as Stripe.Product;
      return price.metadata[visibilityKey] === '1' && product.active && product.metadata[visibilityKey] === '1';
    });

    const formattedPrices = shownPrices.map((price) => {
      const businessSeats = this.getBusinessSeats(price);
      const priceCurrency = price.currency_options?.[currency] ? currency : price.currency;
      const unitAmount = price.currency_options?.[priceCurrency]?.unit_amount;
      const maxSpaceBytes = price.metadata.maxSpaceBytes;

      return {
        id: price.id,
        productId: (price.product as Stripe.Product).id,
        planName: price.metadata.name || undefined,
        type: price.type,
        bytes: maxSpaceBytes ? Number.parseInt(maxSpaceBytes) : undefined,
        interval: this.getInterval(price.recurring?.interval),
        intervalCount: price.recurring?.interval_count,
        commitmentPlan: this.hasAnnualCommitment(price),
        amount: unitAmount == null ? undefined : unitAmount / 100,
        currency: priceCurrency,
        ...businessSeats,
      };
    });

    return formattedPrices;
  }

  async getPrices(currency: string = 'eur'): Promise<Price[]> {
    const prices = await this.provider.prices.search({
      query: 'metadata["show"]:"1" active:"true" currency:"eur"',
      expand: ['data.currency_options', 'data.product'],
      limit: 100,
    });

    return prices.data
      .filter((price) => price.metadata.maxSpaceBytes && price.currency_options)
      .map((price) => {
        const businessSeats = this.getBusinessSeats(price);
        const currencyOptions = price.currency_options![currency] ?? price.currency_options!['eur'];

        return Price.toDomain({
          id: price.id,
          productId: (price.product as Stripe.Product).id,
          bytes: Number.parseInt(price.metadata.maxSpaceBytes),
          interval: this.getInterval(price.recurring?.interval),
          commitmentPlan: this.hasAnnualCommitment(price),
          recurring: price.type === 'recurring',
          amount: currencyOptions.unit_amount as number,
          currency,
          decimalAmount: (currencyOptions.unit_amount as number) / 100,
          type: price.metadata.type === 'business' ? UserType.Business : UserType.Individual,
          planName: price.metadata.name || undefined,
          ...businessSeats,
        });
      });
  }

  async getPriceById(priceId: Price['id'], currency: string = 'eur'): Promise<Price> {
    const price = await this.provider.prices.retrieve(priceId, {
      expand: ['currency_options', 'product'],
    });

    const isBusinessPlan = price.metadata?.type === 'business';

    const businessSeats = isBusinessPlan ? this.getBusinessSeats(price) : undefined;

    return Price.toDomain({
      id: price.id,
      productId: (price.product as Stripe.Product).id,
      bytes: Number.parseInt(price.metadata.maxSpaceBytes),
      interval: this.getInterval(price.recurring?.interval),
      commitmentPlan: this.hasAnnualCommitment(price),
      recurring: price.type === 'recurring',
      amount: price.currency_options![currency].unit_amount as number,
      currency,
      decimalAmount: (price.currency_options![currency].unit_amount as number) / 100,
      type: isBusinessPlan ? UserType.Business : UserType.Individual,
      planName: price.metadata.name || undefined,
      ...businessSeats,
    });
  }

  async updateSubscription(
    subscriptionId: string,
    params: Partial<Stripe.SubscriptionUpdateParams>,
  ): Promise<Subscription> {
    const subscription = await this.provider.subscriptions.update(subscriptionId, params);

    return Subscription.toDomain({
      id: subscription.id,
      customer: subscription.customer as string,
      status: subscription.status as SubscriptionStatus,
      priceId: subscription.items.data[0].price.id,
      currentPeriodEnd: subscription.items.data[0].current_period_end,
      metadata: subscription.metadata,
      startDate: subscription.start_date,
      trialEnd: subscription.trial_end ?? undefined,
    });
  }

  async getSubscription(subscriptionId: string): Promise<Subscription> {
    const subscription = await this.provider.subscriptions.retrieve(subscriptionId, {
      expand: ['plan.product'],
    });

    const paymentMethod =
      typeof subscription.default_payment_method === 'string'
        ? subscription.default_payment_method
        : subscription.default_payment_method?.id;

    return Subscription.toDomain({
      id: subscription.id,
      customer: subscription.customer as string,
      status: subscription.status as SubscriptionStatus,
      currentPeriodEnd: subscription.items.data[0].current_period_end,
      priceId: subscription.items.data[0].price.id,
      startDate: subscription.start_date,
      metadata: subscription.metadata,
      trialEnd: subscription.trial_end ?? undefined,
      paymentMethod,
      cancelAt: subscription.cancel_at ?? undefined,
    });
  }

  async cancelSubscription(subscriptionId: string): Promise<void> {
    await this.provider.subscriptions.cancel(subscriptionId);
  }

  async createInvoice(params?: Partial<Stripe.InvoiceCreateParams>): Promise<Invoice> {
    const invoice = await this.provider.invoices.create(params);

    return Invoice.toDomain({
      id: invoice.id,
      clientSecretId: invoice.confirmation_secret?.client_secret,
      status: invoice.status as InvoiceStatus,
    });
  }

  async addInvoiceItems(
    invoiceId: InvoiceItems['id'],
    customerId: string,
    params: Partial<Stripe.InvoiceItemCreateParams>,
  ): Promise<InvoiceItems> {
    const invoice = await this.provider.invoiceItems.create({
      invoice: invoiceId,
      customer: customerId,
      ...params,
    });

    return InvoiceItems.toDomain({
      id: invoice.id,
    });
  }

  async finalizeInvoice(invoiceId: Invoice['id']): Promise<Invoice> {
    const finalizedInvoice = await this.provider.invoices.finalizeInvoice(invoiceId, {
      expand: ['payments', 'confirmation_secret'],
    });

    return Invoice.toDomain({
      id: finalizedInvoice.id,
      clientSecretId: finalizedInvoice.confirmation_secret?.client_secret,
      status: finalizedInvoice.status as InvoiceStatus,
    });
  }

  private toStripeCustomerParams(params: Partial<UpdateCustomerParams>): Stripe.CustomerCreateParams {
    return {
      ...(params.name && { name: params.name }),
      ...(params.email && { email: params.email }),
      ...(params.phone && { phone: params.phone }),
      ...(params.address && {
        address: {
          line1: params.address.line1 ?? undefined,
          line2: params.address.line2 ?? undefined,
          city: params.address.city ?? undefined,
          state: params.address.state ?? undefined,
          country: params.address.country ?? undefined,
          postal_code: params.address.postalCode ?? undefined,
        },
      }),
      ...(params.metadata && { metadata: params.metadata }),
    };
  }

  private async getLatestChargeId(paymentIntentId: string): Promise<string | undefined> {
    const { latest_charge: latestCharge } = await this.provider.paymentIntents.retrieve(paymentIntentId);

    return typeof latestCharge === 'string' ? latestCharge : latestCharge?.id;
  }

  private hasAnnualCommitment(price: Stripe.Price): boolean {
    return price?.metadata.annualCommitment === 'true';
  }

  private getInterval(interval?: Stripe.Price.Recurring.Interval): PriceInterval {
    switch (interval) {
      case 'year':
        return 'year';
      case 'month':
        return 'month';
      default:
        return 'lifetime';
    }
  }

  private getBusinessSeats(price: Stripe.Price): {
    minimumSeats: number | undefined;
    maximumSeats: number | undefined;
  } {
    return {
      minimumSeats: price.metadata.minimumSeats ? Number.parseInt(price.metadata.minimumSeats) : undefined,
      maximumSeats: price.metadata.maximumSeats ? Number.parseInt(price.metadata.maximumSeats) : undefined,
    };
  }
}
