import Stripe from 'stripe';
import { createStripeClient } from '../../../../../src/app/integrations/stripe/client';
import { StripePrices } from '../../../../../src/app/integrations/stripe/prices';
import { getPrice } from '../../../fixtures';
import { PRODUCT_BASE } from '../../../fixtures/stripe-base.generated';

const stripe = createStripeClient({ secretKey: 'sk_test_stripe_prices', appVersion: '1.0.0' });
const stripePrices = new StripePrices(stripe);

describe('Available prices of a product', () => {
  const currencyOption = (unitAmount: number) => ({
    unit_amount: unitAmount,
    tax_behavior: 'exclusive' as const,
    custom_unit_amount: null,
    unit_amount_decimal: Stripe.Decimal.from(String(unitAmount)),
  });
  const shownProduct = {
    ...PRODUCT_BASE,
    id: 'prod_premium',
    active: true,
    metadata: { show: '1' },
  } as Stripe.Product;
  const shownPrice = (params: Partial<Stripe.Price> = {}) =>
    getPrice({ ...params, product: shownProduct, metadata: { show: '1', ...params.metadata } });

  test('When getting the prices of a product, then its active prices are returned with their billing terms', async () => {
    const monthlyPrice = shownPrice({
      product: 'prod_premium',
      type: 'recurring',
      metadata: { maxSpaceBytes: '2199023255552', name: 'premium', annualCommitment: 'true' },
      recurring: {
        interval: 'month',
        interval_count: 1,
        meter: null,
        usage_type: 'licensed',
        trial_period_days: null,
      },
      currency_options: { eur: currencyOption(1999) },
    });
    const threeYearsPrice = shownPrice({
      product: 'prod_premium',
      type: 'recurring',
      metadata: { maxSpaceBytes: '2199023255552', name: 'premium' },
      recurring: {
        interval: 'year',
        interval_count: 3,
        meter: null,
        usage_type: 'licensed',
        trial_period_days: null,
      },
      currency_options: { eur: currencyOption(28999) },
    });
    const lifetimePrice = shownPrice({
      product: 'prod_premium',
      type: 'one_time',
      metadata: { maxSpaceBytes: '2199023255552', name: 'premium' },
      recurring: null,
      currency_options: { eur: currencyOption(43500) },
    });
    const listSpy = jest
      .spyOn(stripe.prices, 'list')
      .mockResolvedValue({ data: [monthlyPrice, threeYearsPrice, lifetimePrice] } as any);

    const prices = await stripePrices.listAvailableByProduct('prod_premium', 'eur');

    expect(listSpy).toHaveBeenCalledWith({
      product: 'prod_premium',
      active: true,
      expand: ['data.currency_options', 'data.product'],
      limit: 100,
    });
    expect(prices).toStrictEqual([
      {
        id: monthlyPrice.id,
        productId: 'prod_premium',
        planName: 'premium',
        type: 'recurring',
        bytes: 2199023255552,
        interval: 'month',
        intervalCount: 1,
        commitmentPlan: true,
        amount: 19.99,
        currency: 'eur',
        minimumSeats: undefined,
        maximumSeats: undefined,
      },
      {
        id: threeYearsPrice.id,
        productId: 'prod_premium',
        planName: 'premium',
        type: 'recurring',
        bytes: 2199023255552,
        interval: 'year',
        intervalCount: 3,
        commitmentPlan: false,
        amount: 289.99,
        currency: 'eur',
        minimumSeats: undefined,
        maximumSeats: undefined,
      },
      {
        id: lifetimePrice.id,
        productId: 'prod_premium',
        planName: 'premium',
        type: 'one_time',
        bytes: 2199023255552,
        interval: 'lifetime',
        intervalCount: undefined,
        commitmentPlan: false,
        amount: 435,
        currency: 'eur',
        minimumSeats: undefined,
        maximumSeats: undefined,
      },
    ]);
  });

  test('When a price is not marked to be shown, then it is not returned', async () => {
    const shown = shownPrice();
    const hidden = shownPrice({ metadata: { show: '0' } });
    jest.spyOn(stripe.prices, 'list').mockResolvedValue({ data: [shown, hidden] } as any);

    const prices = await stripePrices.listAvailableByProduct('prod_premium', 'eur');

    expect(prices.map((price) => price.id)).toStrictEqual([shown.id]);
  });

  test('When the product is not shown to customers, then none of its prices are returned', async () => {
    const price = { ...shownPrice(), product: { ...shownProduct, metadata: {} } };
    jest.spyOn(stripe.prices, 'list').mockResolvedValue({ data: [price] } as any);

    const prices = await stripePrices.listAvailableByProduct('prod_premium', 'eur');

    expect(prices).toStrictEqual([]);
  });

  test('When the product is archived, then none of its prices are returned', async () => {
    const price = { ...shownPrice(), product: { ...shownProduct, active: false } };
    jest.spyOn(stripe.prices, 'list').mockResolvedValue({ data: [price] } as any);

    const prices = await stripePrices.listAvailableByProduct('prod_premium', 'eur');

    expect(prices).toStrictEqual([]);
  });

  test('When the requested currency is offered, then the amount is returned in that currency', async () => {
    const price = shownPrice({
      currency: 'eur',
      currency_options: { eur: currencyOption(1999), usd: currencyOption(2199) },
    });
    jest.spyOn(stripe.prices, 'list').mockResolvedValue({ data: [price] } as any);

    const [usdPrice] = await stripePrices.listAvailableByProduct('prod_premium', 'usd');

    expect(usdPrice.amount).toBe(21.99);
    expect(usdPrice.currency).toBe('usd');
  });

  test('When the requested currency is not offered, then the amount is returned in the price base currency', async () => {
    const price = shownPrice({ currency: 'eur', currency_options: { eur: currencyOption(1999) } });
    jest.spyOn(stripe.prices, 'list').mockResolvedValue({ data: [price] } as any);

    const [fallbackPrice] = await stripePrices.listAvailableByProduct('prod_premium', 'inr');

    expect(fallbackPrice.amount).toBe(19.99);
    expect(fallbackPrice.currency).toBe('eur');
  });

  test('When the product does not exist, then no prices are returned', async () => {
    jest.spyOn(stripe.prices, 'list').mockRejectedValue(
      new Stripe.errors.StripeInvalidRequestError({
        type: 'invalid_request_error',
        code: 'resource_missing',
        param: 'product',
        message: "No such product: 'prod_unknown'",
      }),
    );

    const prices = await stripePrices.listAvailableByProduct('prod_unknown', 'eur');

    expect(prices).toStrictEqual([]);
  });

  test('When Stripe fails for another reason, then the error is not hidden', async () => {
    const stripeError = new Stripe.errors.StripeInvalidRequestError({
      type: 'invalid_request_error',
      code: 'parameter_invalid_empty',
      param: 'limit',
      message: 'Invalid limit',
    });
    jest.spyOn(stripe.prices, 'list').mockRejectedValue(stripeError);

    await expect(stripePrices.listAvailableByProduct('prod_premium', 'eur')).rejects.toThrow(stripeError);
  });

  test('When a price is free, then its amount is zero', async () => {
    const price = shownPrice({ currency: 'eur', currency_options: { eur: currencyOption(0) } });
    jest.spyOn(stripe.prices, 'list').mockResolvedValue({ data: [price] } as any);

    const [freePrice] = await stripePrices.listAvailableByProduct('prod_premium', 'eur');

    expect(freePrice.amount).toBe(0);
  });

  test('When a price has no storage defined, then its bytes are left undefined', async () => {
    const price = shownPrice({ metadata: {} });
    jest.spyOn(stripe.prices, 'list').mockResolvedValue({ data: [price] } as any);

    const [priceWithoutStorage] = await stripePrices.listAvailableByProduct('prod_premium', 'eur');

    expect(priceWithoutStorage.bytes).toBeUndefined();
  });
});
