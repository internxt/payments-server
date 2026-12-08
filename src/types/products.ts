import Stripe from 'stripe';

export interface Product {
  id: string;
  name: string;
}

export interface ProductPrice {
  id: string;
  productId: string;
  planName?: string;
  type: Stripe.Price.Type;
  bytes?: number;
  interval?: Stripe.Price.Recurring.Interval;
  intervalCount?: number;
  commitmentPlan: boolean;
  amount?: number;
  currency: string;
  minimumSeats?: number;
  maximumSeats?: number;
}

export interface ProductWithPrices extends Product {
  prices: ProductPrice[];
}

export interface ProductPriceWithTaxes extends ProductPrice {
  tax: number;
  amountWithTax?: number;
}
