import Stripe from 'stripe';

type PriceInterval = 'year' | 'month' | 'lifetime';

export interface ProductPrice {
  id: string;
  productId: string;
  planName?: string;
  type: Stripe.Price.Type;
  bytes?: number;
  interval?: PriceInterval;
  intervalCount?: number;
  commitmentPlan: boolean;
  amount?: number;
  currency: string;
  minimumSeats?: number;
  maximumSeats?: number;
}

export class StripePrices {
  constructor(private readonly client: Stripe) {}

  async listAvailableByProduct(productId: string, currency: string = 'eur'): Promise<ProductPrice[]> {
    const prices = await this.client.prices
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
      return price.metadata.show === '1' && product.active && product.metadata.show === '1';
    });

    const formattedPrices = shownPrices.map((price) => this.toPrice(price, currency));

    return formattedPrices;
  }

  private toPrice(price: Stripe.Price, currency: string): ProductPrice {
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
      ...this.getBusinessSeats(price),
    };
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
