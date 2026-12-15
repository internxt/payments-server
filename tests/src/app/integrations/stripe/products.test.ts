import { createStripeClient } from '../../../../../src/app/integrations/stripe/client';
import { StripeProducts } from '../../../../../src/app/integrations/stripe/products';
import { getProduct } from '../../../fixtures';

const stripe = createStripeClient({ secretKey: 'sk_test_stripe_products', appVersion: '1.0.0' });
const stripeProducts = new StripeProducts(stripe);

describe('Products shown to customers', () => {
  test('When listing the products, then only the active products shown to customers are returned with their id and name', async () => {
    const product = getProduct({});
    const searchSpy = jest.spyOn(stripe.products, 'search').mockResolvedValue({ data: [product] } as any);

    const products = await stripeProducts.listShown();

    expect(products).toStrictEqual([{ id: product.id, name: product.name }]);
    expect(searchSpy).toHaveBeenCalledWith({ query: "active:'true' AND metadata['show']:'1'", limit: 20 });
  });

  test('When listing the products of a type, then only the products of that type are searched', async () => {
    const searchSpy = jest.spyOn(stripe.products, 'search').mockResolvedValue({ data: [] } as any);

    await stripeProducts.listShown('business');

    expect(searchSpy).toHaveBeenCalledWith({
      query: "active:'true' AND metadata['show']:'1' AND metadata['type']:'business'",
      limit: 20,
    });
  });
});
