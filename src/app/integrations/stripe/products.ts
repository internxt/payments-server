import Stripe from 'stripe';

export type ProductType = 'individual' | 'business' | 'object-storage';

export interface Product {
  id: string;
  name: string;
}

export class StripeProducts {
  constructor(private readonly client: Stripe) {}

  async listAvailable(type?: ProductType): Promise<Product[]> {
    const typeFilter = type ? ` AND metadata['type']:'${type}'` : '';
    const query = `active:'true' AND metadata['show']:'1'${typeFilter}`;

    const { data: products } = await this.client.products.search({
      query,
      limit: 20,
    });

    const formattedProducts = products.map((product) => ({
      id: product.id,
      name: product.name,
    }));

    return formattedProducts;
  }
}
