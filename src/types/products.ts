import { Product } from '../app/integrations/stripe/products';
import { ProductPrice } from '../app/integrations/stripe/prices';

export type { Product, ProductPrice };

export interface ProductWithPrices extends Product {
  prices: ProductPrice[];
}

export interface ProductPriceWithTaxes extends ProductPrice {
  tax: number;
  amountWithTax?: number;
}
