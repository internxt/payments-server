import Stripe from 'stripe';
import { StripePrices } from './prices';
import { StripeProducts } from './products';

export class StripeProvider {
  readonly products: StripeProducts;
  readonly prices: StripePrices;

  constructor(client: Stripe) {
    this.products = new StripeProducts(client);
    this.prices = new StripePrices(client);
  }
}
