import Stripe from 'stripe';
import { createStripeClient } from '../../../../../src/app/integrations/stripe/client';
import { StripePrices } from '../../../../../src/app/integrations/stripe/prices';
import { getPrice } from '../../../fixtures';
import { Price } from '../../../../../src/infrastructure/domain/entities/price';
import { UserType } from '../../../../../src/core/users/User';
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

describe('Price by id', () => {
  test('When the price is not sold in the requested currency, then it is returned in its own currency', async () => {
    const stripePrice = getPrice({
      currency: 'usd',
      unit_amount: 1099,
      product: 'prod_test',
      currency_options: {},
    });
    jest.spyOn(stripe.prices, 'retrieve').mockResolvedValue(stripePrice as any);

    const price = await stripePrices.getById(stripePrice.id, 'eur');

    expect(price.currency).toBe('usd');
    expect(price.amount).toBe(1099);
    expect(price.decimalAmount).toBe(10.99);
  });

  test('When the price is named after a plan, then the plan name is kept', async () => {
    const stripePrice = getPrice({
      metadata: { maxSpaceBytes: '2199023255552', type: 'individual', name: 'ultimate' },
      product: 'prod_ultimate',
      currency_options: {
        eur: {
          unit_amount: 999,
          tax_behavior: 'exclusive',
          custom_unit_amount: null,
          unit_amount_decimal: Stripe.Decimal.from('999'),
        },
      },
    });
    jest.spyOn(stripe.prices, 'retrieve').mockResolvedValue(stripePrice as any);

    const price = await stripePrices.getById(stripePrice.id, 'eur');

    expect(price.planName).toBe('ultimate');
  });

  test('When getting a price by its ID, then the price is returned with the correct data', async () => {
    const stripePrice = getPrice({
      metadata: { maxSpaceBytes: '107374182400', type: 'individual', annualCommitment: 'false' },
      recurring: {
        interval: 'year',
        interval_count: 1,
        meter: null,
        usage_type: 'licensed',
        trial_period_days: null,
      },
      product: 'prod_test',
      currency_options: {
        eur: {
          unit_amount: 999,
          tax_behavior: 'exclusive',
          custom_unit_amount: null,
          unit_amount_decimal: Stripe.Decimal.from('999'),
        },
      },
    });

    const retrieveSpy = jest.spyOn(stripe.prices, 'retrieve').mockResolvedValue(stripePrice as any);

    const price = await stripePrices.getById(stripePrice.id, 'eur');

    expect(retrieveSpy).toHaveBeenCalledWith(stripePrice.id, { expand: ['currency_options'] });
    expect(price).toStrictEqual(
      Price.toDomain({
        id: stripePrice.id,
        productId: 'prod_test',
        bytes: Number(stripePrice.metadata.maxSpaceBytes),
        interval: 'year',
        commitmentPlan: false,
        recurring: true,
        amount: 999,
        currency: stripePrice.currency,
        decimalAmount: 9.99,
        type: UserType.Individual,
      }),
    );
  });

  test('When getting a business price by its ID, then the seat limits are included', async () => {
    const stripePrice = getPrice({
      metadata: {
        bytes: '107374182400',
        type: 'business',
        annualCommitment: 'false',
        minimumSeats: '1',
        maximumSeats: '10',
      },
      recurring: {
        interval: 'year',
        interval_count: 1,
        meter: null,
        usage_type: 'licensed',
        trial_period_days: null,
      },
      product: 'prod_business',
      currency_options: {
        eur: {
          unit_amount: 5000,
          tax_behavior: 'exclusive',
          custom_unit_amount: null,
          unit_amount_decimal: Stripe.Decimal.from('5000'),
        },
      },
    });

    jest.spyOn(stripe.prices, 'retrieve').mockResolvedValue(stripePrice as any);

    const price = await stripePrices.getById(stripePrice.id, 'eur');

    expect(price.type).toBe(UserType.Business);
    expect(price.minimumSeats).toBe(1);
    expect(price.maximumSeats).toBe(10);
  });

  test('When the price has an annual commitment, then the price is returned indicating that', async () => {
    const stripePrice = getPrice({
      metadata: { bytes: '107374182400', type: 'individual', annualCommitment: 'true' },
      recurring: {
        interval: 'year',
        interval_count: 1,
        meter: null,
        usage_type: 'licensed',
        trial_period_days: null,
      },
      product: 'prod_test',
      currency_options: {
        eur: {
          unit_amount: 999,
          tax_behavior: 'exclusive',
          custom_unit_amount: null,
          unit_amount_decimal: Stripe.Decimal.from('999'),
        },
      },
    });

    jest.spyOn(stripe.prices, 'retrieve').mockResolvedValue(stripePrice as any);

    const price = await stripePrices.getById(stripePrice.id, 'eur');

    expect(price.isCommitmentPlan).toBeTruthy();
  });

  test('When the price is a business plan, then the price is returned indicating that', async () => {
    const stripePrice = getPrice({
      metadata: { bytes: '107374182400', type: 'business' },
      recurring: {
        interval: 'year',
        interval_count: 1,
        meter: null,
        usage_type: 'licensed',
        trial_period_days: null,
      },
      product: 'prod_test',
      currency_options: {
        eur: {
          unit_amount: 999,
          tax_behavior: 'exclusive',
          custom_unit_amount: null,
          unit_amount_decimal: Stripe.Decimal.from('999'),
        },
      },
    });

    jest.spyOn(stripe.prices, 'retrieve').mockResolvedValue(stripePrice as any);

    const price = await stripePrices.getById(stripePrice.id, 'eur');

    expect(price.isBusinessPlan).toBeTruthy();
  });

  test('When the price is a one-time payment, then the interval is lifetime', async () => {
    const stripePrice = getPrice({
      metadata: { bytes: '107374182400', type: 'individual' },
      recurring: null,
      type: 'one_time',
      product: 'prod_test',
      currency_options: {
        eur: {
          unit_amount: 999,
          tax_behavior: 'exclusive',
          custom_unit_amount: null,
          unit_amount_decimal: Stripe.Decimal.from('999'),
        },
      },
    });

    jest.spyOn(stripe.prices, 'retrieve').mockResolvedValue(stripePrice as any);

    const price = await stripePrices.getById(stripePrice.id, 'eur');

    expect(price.interval).toBe('lifetime');
  });
});

describe('Available prices', () => {
  test('When getting all available prices, then all prices are returned with the correct data', async () => {
    const stripePrice = getPrice({
      metadata: { show: '1', maxSpaceBytes: '107374182400', type: 'individual', annualCommitment: 'false' },
      recurring: {
        interval: 'year',
        interval_count: 1,
        meter: null,
        usage_type: 'licensed',
        trial_period_days: null,
      },
      product: 'prod_test',
      currency_options: {
        eur: {
          unit_amount: 999,
          tax_behavior: 'exclusive',
          custom_unit_amount: null,
          unit_amount_decimal: Stripe.Decimal.from('999'),
        },
      },
    });

    const searchSpy = jest.spyOn(stripe.prices, 'search').mockResolvedValue({
      data: [stripePrice],
    } as any);

    const prices = await stripePrices.listAvailable('eur');

    expect(searchSpy).toHaveBeenCalledWith({
      query: 'metadata["show"]:"1" active:"true" currency:"eur"',
      expand: ['data.currency_options'],
      limit: 100,
    });
    expect(prices).toHaveLength(1);
    expect(prices[0]).toStrictEqual(
      Price.toDomain({
        id: stripePrice.id,
        productId: 'prod_test',
        bytes: Number(stripePrice.metadata.maxSpaceBytes),
        interval: 'year',
        commitmentPlan: false,
        recurring: true,
        amount: 999,
        currency: stripePrice.currency,
        decimalAmount: 9.99,
        type: UserType.Individual,
      }),
    );
  });

  test('When getting all available prices for a business plan, then the seat limits are included', async () => {
    const stripePrice = getPrice({
      metadata: {
        show: '1',
        maxSpaceBytes: '107374182400',
        type: 'business',
        annualCommitment: 'false',
        minimumSeats: '1',
        maximumSeats: '10',
      },
      recurring: {
        interval: 'month',
        interval_count: 1,
        meter: null,
        usage_type: 'licensed',
        trial_period_days: null,
      },
      product: 'prod_business',
      currency_options: {
        eur: {
          unit_amount: 2000,
          tax_behavior: 'exclusive',
          custom_unit_amount: null,
          unit_amount_decimal: Stripe.Decimal.from('2000'),
        },
      },
    });

    jest.spyOn(stripe.prices, 'search').mockResolvedValue({
      data: [stripePrice],
    } as any);

    const prices = await stripePrices.listAvailable('eur');

    expect(prices[0].type).toBe(UserType.Business);
    expect(prices[0].minimumSeats).toBe(1);
    expect(prices[0].maximumSeats).toBe(10);
  });

  test('When a price is named after a plan, then the plan name is kept', async () => {
    const stripePrice = getPrice({
      metadata: { show: '1', maxSpaceBytes: '2199023255552', type: 'individual', name: 'premium' },
      product: 'prod_premium',
      currency_options: {
        eur: {
          unit_amount: 999,
          tax_behavior: 'exclusive',
          custom_unit_amount: null,
          unit_amount_decimal: Stripe.Decimal.from('999'),
        },
      },
    });
    jest.spyOn(stripe.prices, 'search').mockResolvedValue({ data: [stripePrice] } as any);

    const prices = await stripePrices.listAvailable('eur');

    expect(prices[0].planName).toBe('premium');
  });
});
