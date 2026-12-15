import {
  getConfirmationToken,
  getCreatedSubscription,
  getCustomer,
  getInvoice,
  getInvoiceItems,
  getPaymentMethod,
  getPrice,
  getProduct,
} from '../../fixtures';
import { StripeAdapter } from '../../../../src/infrastructure/adapters/stripe.adapter';
import Stripe from 'stripe';
import { Customer } from '../../../../src/infrastructure/domain/entities/customer';
import { InvalidConfirmationTokenError, UserNotFoundError } from '../../../../src/errors/PaymentErrors';
import { ConfirmationToken } from '../../../../src/infrastructure/domain/entities/confirmationToken';
import { PaymentMethod } from '../../../../src/infrastructure/domain/entities/paymentMethod';
import { Price } from '../../../../src/infrastructure/domain/entities/price';
import { UserType } from '../../../../src/core/users/User';
import { PRODUCT_BASE } from '../../fixtures/stripe-base.generated';
import { Subscription, SubscriptionStatus } from '../../../../src/infrastructure/domain/entities/subscription';
import { Invoice, InvoiceStatus } from '../../../../src/infrastructure/domain/entities/invoice';
import { InvoiceItems } from '../../../../src/infrastructure/domain/entities/invoiceItems';
import { EU_COUNTRIES } from '../../../../src/constants';
import { createStripeClient } from '../../../../src/app/integrations/stripe/client';

const stripe = createStripeClient({ secretKey: 'sk_test_stripe_adapter', appVersion: '1.0.0' });
const stripeAdapter = new StripeAdapter(stripe);

describe('Stripe Adapter', () => {
  describe('Create customer', () => {
    test('When creating a customer, then the customer is created and the correct data is returned', async () => {
      const mockedCustomer = getCustomer();

      jest.spyOn(stripe.customers, 'create').mockResolvedValue(mockedCustomer as Stripe.Response<Stripe.Customer>);

      const metadata = { referralCode: 'ABC123' };

      const createdCustomer = await stripeAdapter.createCustomer({
        email: mockedCustomer.email as string,
        name: mockedCustomer.name as string,
        address: {
          line1: mockedCustomer.address?.line1 ?? '',
          line2: mockedCustomer.address?.line2 ?? '',
          city: mockedCustomer.address?.city ?? '',
          state: mockedCustomer.address?.state ?? '',
          country: mockedCustomer.address?.country ?? '',
          postalCode: mockedCustomer.address?.postal_code ?? '',
        },
        metadata,
      });

      expect(createdCustomer).toStrictEqual(Customer.toDomain(mockedCustomer));
    });
  });

  describe('Update customer', () => {
    test('When updating a customer, then the customer is updated and the correct data is returned', async () => {
      const mockedCustomer = getCustomer();

      jest.spyOn(stripe.customers, 'update').mockResolvedValue(mockedCustomer as Stripe.Response<Stripe.Customer>);

      const updatedCustomer = await stripeAdapter.updateCustomer(mockedCustomer.id, {
        email: mockedCustomer.email as string,
        name: mockedCustomer.name as string,
        address: {
          line1: mockedCustomer.address?.line1 ?? '',
          line2: mockedCustomer.address?.line2 ?? '',
          city: mockedCustomer.address?.city ?? '',
          state: mockedCustomer.address?.state ?? '',
          country: mockedCustomer.address?.country ?? '',
          postalCode: mockedCustomer.address?.postal_code ?? '',
        },
      });

      expect(updatedCustomer).toStrictEqual(Customer.toDomain(mockedCustomer));
    });

    test('When address is not provided, then the existing address should be preserved', async () => {
      const originalAddress = {
        postal_code: '08001',
        country: 'ES',
        city: 'Barcelona',
        line1: 'Carrer Major 1',
        line2: 'Piso 2',
        state: 'Catalunya',
      };

      const initialCustomer = getCustomer({
        name: 'Original Name',
        email: 'original@internxt.com',
        address: originalAddress,
      });

      const updatedCustomer = getCustomer({
        id: initialCustomer.id,
        name: 'Updated Name',
        email: 'original@internxt.com',
        address: originalAddress,
      });

      const updateSpy = jest
        .spyOn(stripe.customers, 'update')
        .mockResolvedValue(updatedCustomer as Stripe.Response<Stripe.Customer>);

      const result = await stripeAdapter.updateCustomer(initialCustomer.id, {
        name: 'Updated Name',
      });

      expect(updateSpy).toHaveBeenCalledWith(initialCustomer.id, {
        name: 'Updated Name',
      });
      expect(updateSpy).toHaveBeenCalledWith(
        expect.any(String),
        expect.not.objectContaining({ address: expect.anything() }),
      );

      expect(result.name).toBe('Updated Name');
      expect(result.address).toStrictEqual({
        line1: originalAddress.line1,
        line2: originalAddress.line2,
        city: originalAddress.city,
        state: originalAddress.state,
        country: originalAddress.country,
        postalCode: originalAddress.postal_code,
      });
    });
  });

  describe('Get customer', () => {
    test('When getting a customer, then the customer is returned', async () => {
      const mockedCustomer = getCustomer();

      jest.spyOn(stripe.customers, 'retrieve').mockResolvedValue(mockedCustomer as Stripe.Response<Stripe.Customer>);

      const customer = await stripeAdapter.getCustomer(mockedCustomer.id);

      expect(customer).toStrictEqual(Customer.toDomain(mockedCustomer));
    });

    test('When the customer does not exists, then an error indicating so is thrown', async () => {
      const mockedCustomer = {
        deleted: true,
      };
      const mockedError = new UserNotFoundError();

      jest.spyOn(stripe.customers, 'retrieve').mockResolvedValue(mockedCustomer as any);

      await expect(stripeAdapter.getCustomer('')).rejects.toThrow(mockedError);
    });
  });

  describe('Search customer', () => {
    test('When searching a customer, then the customer is returned', async () => {
      const mockedCustomer = getCustomer();

      jest.spyOn(stripe.customers, 'search').mockResolvedValue({
        data: [mockedCustomer],
      } as any);

      const customer = await stripeAdapter.searchCustomer(mockedCustomer.email as string);

      expect(customer).toStrictEqual([Customer.toDomain(mockedCustomer)]);
    });

    test('When searching a customer and there is no match, then an error indicating so is thrown', async () => {
      const mockedError = new UserNotFoundError();
      const mockedCustomer = getCustomer();

      jest.spyOn(stripe.customers, 'search').mockResolvedValue({
        data: [],
        total_count: 0,
      } as any);

      await expect(stripeAdapter.searchCustomer(mockedCustomer.email as string)).rejects.toThrow(mockedError);
    });
  });

  describe('Get a payment confirmation token', () => {
    test('When the token exists, then it is returned with its creation, expiration and usage', async () => {
      const stripeConfirmationToken = getConfirmationToken({
        created: 1_700_000_000,
        expires_at: 1_700_043_200,
        payment_intent: 'pi_123',
      });
      jest
        .spyOn(stripe.confirmationTokens, 'retrieve')
        .mockResolvedValue(stripeConfirmationToken as Stripe.Response<Stripe.ConfirmationToken>);

      const confirmationToken = await stripeAdapter.getConfirmationToken(stripeConfirmationToken.id);

      expect(confirmationToken).toStrictEqual(
        new ConfirmationToken({
          id: stripeConfirmationToken.id,
          createdAt: new Date(1_700_000_000_000),
          expiresAt: new Date(1_700_043_200_000),
          isAlreadyUsed: true,
        }),
      );
    });

    test('When Stripe does not know the token, then an error indicating it is invalid is thrown', async () => {
      jest.spyOn(stripe.confirmationTokens, 'retrieve').mockRejectedValue(
        new Stripe.errors.StripeInvalidRequestError({
          type: 'invalid_request_error',
          code: 'resource_missing',
          message: 'No such confirmationtoken',
        }),
      );

      await expect(stripeAdapter.getConfirmationToken('ctoken_unknown')).rejects.toThrow(InvalidConfirmationTokenError);
    });

    test('When Stripe fails for another reason, then the error is not hidden', async () => {
      const stripeOutage = new Stripe.errors.StripeAPIError({ type: 'api_error', message: 'Stripe is down' });
      jest.spyOn(stripe.confirmationTokens, 'retrieve').mockRejectedValue(stripeOutage);

      await expect(stripeAdapter.getConfirmationToken('ctoken_123')).rejects.toBe(stripeOutage);
    });
  });

  describe('Get Payment methods', () => {
    test('When retrieving a payment method, then the payment method is returned', async () => {
      const mockedPaymentMethod = getPaymentMethod();

      jest
        .spyOn(stripe.paymentMethods, 'retrieve')
        .mockResolvedValue(mockedPaymentMethod as Stripe.Response<Stripe.PaymentMethod>);

      const paymentMethod = await stripeAdapter.retrievePaymentMethod(mockedPaymentMethod.id);

      expect(paymentMethod).toStrictEqual(PaymentMethod.toDomain(mockedPaymentMethod));
    });
  });

  describe('Get prices', () => {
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
        product: { ...PRODUCT_BASE, id: 'prod_test' } as Stripe.Product,
        currency_options: {
          eur: {
            unit_amount: 999,
            tax_behavior: 'exclusive',
            custom_unit_amount: null,
            unit_amount_decimal: Stripe.Decimal.from('999'),
          },
        },
      });

      jest.spyOn(stripe.prices, 'search').mockResolvedValue({
        data: [stripePrice],
      } as any);

      const prices = await stripeAdapter.getPrices('eur');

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
        product: { ...PRODUCT_BASE, id: 'prod_business' } as Stripe.Product,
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

      const prices = await stripeAdapter.getPrices('eur');

      expect(prices[0].type).toBe(UserType.Business);
      expect(prices[0].minimumSeats).toBe(1);
      expect(prices[0].maximumSeats).toBe(10);
    });

    test('When a price is named after a plan, then the plan name is kept', async () => {
      const stripePrice = getPrice({
        metadata: { show: '1', maxSpaceBytes: '2199023255552', type: 'individual', name: 'premium' },
        product: { ...PRODUCT_BASE, id: 'prod_premium' } as Stripe.Product,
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

      const prices = await stripeAdapter.getPrices('eur');

      expect(prices[0].planName).toBe('premium');
    });
  });

  describe('Get products', () => {
    test('When getting the products, then only active products shown to customers are searched', async () => {
      const product = getProduct({});
      const searchSpy = jest.spyOn(stripe.products, 'search').mockResolvedValue({ data: [product] } as any);

      const products = await stripeAdapter.getProducts();

      expect(products).toStrictEqual([product]);
      expect(searchSpy).toHaveBeenCalledWith({ query: "active:'true' AND metadata['show']:'1'", limit: 20 });
    });

    test('When getting the products of a user type, then only the products of that type are searched', async () => {
      const searchSpy = jest.spyOn(stripe.products, 'search').mockResolvedValue({ data: [] } as any);

      await stripeAdapter.getProducts(UserType.Business);

      expect(searchSpy).toHaveBeenCalledWith({
        query: "active:'true' AND metadata['show']:'1' AND metadata['type']:'business'",
        limit: 20,
      });
    });

    test('When getting the preview products, then the products marked for preview are searched', async () => {
      const searchSpy = jest.spyOn(stripe.products, 'search').mockResolvedValue({ data: [] } as any);

      await stripeAdapter.getProducts(UserType.Individual, true);

      expect(searchSpy).toHaveBeenCalledWith({
        query: "active:'true' AND metadata['show_preview']:'1' AND metadata['type']:'individual'",
        limit: 20,
      });
    });
  });

  describe('Get prices by product', () => {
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

      const prices = await stripeAdapter.getPricesByProductId('prod_premium', 'eur');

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

      const prices = await stripeAdapter.getPricesByProductId('prod_premium', 'eur');

      expect(prices.map((price) => price.id)).toStrictEqual([shown.id]);
    });

    test('When the product is not shown to customers, then none of its prices are returned', async () => {
      const price = { ...shownPrice(), product: { ...shownProduct, metadata: {} } };
      jest.spyOn(stripe.prices, 'list').mockResolvedValue({ data: [price] } as any);

      const prices = await stripeAdapter.getPricesByProductId('prod_premium', 'eur');

      expect(prices).toStrictEqual([]);
    });

    test('When the preview prices are requested, then only the prices and products marked for preview are returned', async () => {
      const previewProduct = { ...shownProduct, metadata: { show: '0', show_preview: '1' } };
      const previewPrice = getPrice({ product: previewProduct, metadata: { show: '0', show_preview: '1' } });
      const shownOnlyPrice = getPrice({ product: previewProduct, metadata: { show: '1' } });
      jest.spyOn(stripe.prices, 'list').mockResolvedValue({ data: [previewPrice, shownOnlyPrice] } as any);

      const previewPrices = await stripeAdapter.getPricesByProductId('prod_premium', 'eur', true);
      const shownPrices = await stripeAdapter.getPricesByProductId('prod_premium', 'eur');

      expect(previewPrices.map((price) => price.id)).toStrictEqual([previewPrice.id]);
      expect(shownPrices).toStrictEqual([]);
    });

    test('When the product is archived, then none of its prices are returned', async () => {
      const price = { ...shownPrice(), product: { ...shownProduct, active: false } };
      jest.spyOn(stripe.prices, 'list').mockResolvedValue({ data: [price] } as any);

      const prices = await stripeAdapter.getPricesByProductId('prod_premium', 'eur');

      expect(prices).toStrictEqual([]);
    });

    test('When the requested currency is offered, then the amount is returned in that currency', async () => {
      const price = shownPrice({
        currency: 'eur',
        currency_options: { eur: currencyOption(1999), usd: currencyOption(2199) },
      });
      jest.spyOn(stripe.prices, 'list').mockResolvedValue({ data: [price] } as any);

      const [usdPrice] = await stripeAdapter.getPricesByProductId('prod_premium', 'usd');

      expect(usdPrice.amount).toBe(21.99);
      expect(usdPrice.currency).toBe('usd');
    });

    test('When the requested currency is not offered, then the amount is returned in the price base currency', async () => {
      const price = shownPrice({ currency: 'eur', currency_options: { eur: currencyOption(1999) } });
      jest.spyOn(stripe.prices, 'list').mockResolvedValue({ data: [price] } as any);

      const [fallbackPrice] = await stripeAdapter.getPricesByProductId('prod_premium', 'inr');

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

      const prices = await stripeAdapter.getPricesByProductId('prod_unknown', 'eur');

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

      await expect(stripeAdapter.getPricesByProductId('prod_premium', 'eur')).rejects.toThrow(stripeError);
    });

    test('When a price is free, then its amount is zero', async () => {
      const price = shownPrice({ currency: 'eur', currency_options: { eur: currencyOption(0) } });
      jest.spyOn(stripe.prices, 'list').mockResolvedValue({ data: [price] } as any);

      const [freePrice] = await stripeAdapter.getPricesByProductId('prod_premium', 'eur');

      expect(freePrice.amount).toBe(0);
    });

    test('When a price has no storage defined, then its bytes are left undefined', async () => {
      const price = shownPrice({ metadata: {} });
      jest.spyOn(stripe.prices, 'list').mockResolvedValue({ data: [price] } as any);

      const [priceWithoutStorage] = await stripeAdapter.getPricesByProductId('prod_premium', 'eur');

      expect(priceWithoutStorage.bytes).toBeUndefined();
    });
  });

  describe('Get price by ID', () => {
    test('When the price is named after a plan, then the plan name is kept', async () => {
      const stripePrice = getPrice({
        metadata: { maxSpaceBytes: '2199023255552', type: 'individual', name: 'ultimate' },
        product: { ...PRODUCT_BASE, id: 'prod_ultimate' } as Stripe.Product,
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

      const price = await stripeAdapter.getPriceById(stripePrice.id, 'eur');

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
        product: { ...PRODUCT_BASE, id: 'prod_test' } as Stripe.Product,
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

      const price = await stripeAdapter.getPriceById(stripePrice.id, 'eur');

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
        product: { ...PRODUCT_BASE, id: 'prod_business' } as Stripe.Product,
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

      const price = await stripeAdapter.getPriceById(stripePrice.id, 'eur');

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
        product: { ...PRODUCT_BASE, id: 'prod_test' } as Stripe.Product,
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

      const price = await stripeAdapter.getPriceById(stripePrice.id, 'eur');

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
        product: { ...PRODUCT_BASE, id: 'prod_test' } as Stripe.Product,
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

      const price = await stripeAdapter.getPriceById(stripePrice.id, 'eur');

      expect(price.isBusinessPlan).toBeTruthy();
    });

    test('When the price is a one-time payment, then the interval is lifetime', async () => {
      const stripePrice = getPrice({
        metadata: { bytes: '107374182400', type: 'individual' },
        recurring: null,
        type: 'one_time',
        product: { ...PRODUCT_BASE, id: 'prod_test' } as Stripe.Product,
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

      const price = await stripeAdapter.getPriceById(stripePrice.id, 'eur');

      expect(price.interval).toBe('lifetime');
    });
  });

  describe('Updating a subscription', () => {
    test('When updating a subscription, then the subscription is updated and mapped to a subscription entity', async () => {
      const stripeSubscription = getCreatedSubscription({ status: 'active', trial_end: null });

      const updateSpy = jest.spyOn(stripe.subscriptions, 'update').mockResolvedValue(stripeSubscription as any);

      const params = { cancel_at: 1800000000 };
      const subscription = await stripeAdapter.updateSubscription(stripeSubscription.id, params);

      expect(updateSpy).toHaveBeenCalledWith(stripeSubscription.id, params);
      expect(subscription).toStrictEqual(
        Subscription.toDomain({
          id: stripeSubscription.id,
          customer: stripeSubscription.customer as string,
          status: stripeSubscription.status as SubscriptionStatus,
          priceId: stripeSubscription.items.data[0].price.id,
          currentPeriodEnd: stripeSubscription.items.data[0].current_period_end,
          metadata: stripeSubscription.metadata,
          startDate: stripeSubscription.start_date,
        }),
      );
    });

    test('When updating a trialing subscription, then the entity reflects the trial state', async () => {
      const trialEnd = 1800000000;
      const stripeSubscription = getCreatedSubscription({ status: 'trialing', trial_end: trialEnd });

      jest.spyOn(stripe.subscriptions, 'update').mockResolvedValue(stripeSubscription as any);

      const subscription = await stripeAdapter.updateSubscription(stripeSubscription.id, {});

      expect(subscription.isTrialing).toBeTruthy();
      expect(subscription.trialEnd).toBe(trialEnd);
    });
  });

  describe('Getting a subscription', () => {
    test('When getting a subscription, then it is retrieved and mapped to a subscription entity', async () => {
      const stripeSubscription = getCreatedSubscription({ status: 'active', trial_end: null });

      const retrieveSpy = jest.spyOn(stripe.subscriptions, 'retrieve').mockResolvedValue(stripeSubscription as any);

      const subscription = await stripeAdapter.getSubscription(stripeSubscription.id);

      expect(retrieveSpy).toHaveBeenCalledWith(stripeSubscription.id, { expand: ['plan.product'] });
      expect(subscription).toStrictEqual(
        Subscription.toDomain({
          id: stripeSubscription.id,
          customer: stripeSubscription.customer as string,
          status: stripeSubscription.status as SubscriptionStatus,
          currentPeriodEnd: stripeSubscription.items.data[0].current_period_end,
          priceId: stripeSubscription.items.data[0].price.id,
          startDate: stripeSubscription.start_date,
          metadata: stripeSubscription.metadata,
          trialEnd: undefined,
          paymentMethod: (stripeSubscription.default_payment_method as Stripe.PaymentMethod).id as string,
        }),
      );
    });

    test('When getting a trialing subscription, then the entity reflects the trial state', async () => {
      const trialEnd = 1800000000;
      const stripeSubscription = getCreatedSubscription({ status: 'trialing', trial_end: trialEnd });

      jest.spyOn(stripe.subscriptions, 'retrieve').mockResolvedValue(stripeSubscription as any);

      const subscription = await stripeAdapter.getSubscription(stripeSubscription.id);

      expect(subscription.isTrialing).toBeTruthy();
      expect(subscription.trialEnd).toBe(trialEnd);
    });
  });

  describe('Creating an invoice', () => {
    test('When creating an invoice, then the invoice is created and the entity is mapped and returned', async () => {
      const mockedInvoice = getInvoice({ confirmation_secret: { client_secret: 'pi_secret', type: 'payment_intent' } });

      jest.spyOn(stripe.invoices, 'create').mockResolvedValue(mockedInvoice as any);

      const invoice = await stripeAdapter.createInvoice({
        customer: mockedInvoice.customer as string,
      });

      expect(invoice).toStrictEqual(
        Invoice.toDomain({
          id: mockedInvoice.id as string,
          clientSecretId: 'pi_secret',
          status: mockedInvoice.status as InvoiceStatus,
        }),
      );
    });
  });

  describe('Finalizing an invoice', () => {
    test('When finalizing an invoice, then the invoice is finalized and the entity is mapped and returned', async () => {
      const mockedInvoice = getInvoice({ confirmation_secret: { client_secret: 'pi_secret', type: 'payment_intent' } });

      jest.spyOn(stripe.invoices, 'finalizeInvoice').mockResolvedValue(mockedInvoice as any);

      const invoice = await stripeAdapter.finalizeInvoice(mockedInvoice.id as string);

      expect(invoice).toStrictEqual(
        Invoice.toDomain({
          id: mockedInvoice.id as string,
          clientSecretId: 'pi_secret',
          status: mockedInvoice.status as InvoiceStatus,
        }),
      );
    });
  });

  describe('Adding invoice items', () => {
    test('When adding invoice items, then the invoice items are added and the entity is mapped and returned', async () => {
      const mockedInvoiceItems = getInvoiceItems();

      jest.spyOn(stripe.invoiceItems, 'create').mockResolvedValue({
        ...mockedInvoiceItems,
        lastResponse: {} as any,
      });

      const invoice = await stripeAdapter.addInvoiceItems(
        mockedInvoiceItems.id,
        mockedInvoiceItems.customer as string,
        {},
      );

      expect(invoice).toStrictEqual(
        InvoiceItems.toDomain({
          id: mockedInvoiceItems.id,
        }),
      );
    });
  });

  describe('Tax registrations', () => {
    const asAsyncIterable = (registrations: Partial<Stripe.Tax.Registration>[]) => ({
      async *[Symbol.asyncIterator]() {
        for (const registration of registrations) {
          yield registration as Stripe.Tax.Registration;
        }
      },
    });

    afterEach(() => {
      stripeAdapter.taxRegistrations = new Set<string>();
    });

    test('When a standard registration is synced, then only its country is stored', async () => {
      jest
        .spyOn(stripe.tax.registrations, 'list')
        .mockReturnValue(asAsyncIterable([{ country: 'ES', country_options: { es: { type: 'standard' } } }]) as any);

      await stripeAdapter.syncTaxRegistrations();

      expect(stripeAdapter.taxRegistrations.has('ES')).toBe(true);
      expect(stripeAdapter.taxRegistrations.has('FR')).toBe(false);
    });

    test('When an OSS union registration is synced, then the whole EU is stored', async () => {
      jest
        .spyOn(stripe.tax.registrations, 'list')
        .mockReturnValue(asAsyncIterable([{ country: 'ES', country_options: { es: { type: 'oss_union' } } }]) as any);

      await stripeAdapter.syncTaxRegistrations();

      EU_COUNTRIES.forEach((country) => {
        expect(stripeAdapter.taxRegistrations.has(country)).toBe(true);
      });
    });

    test('When registrations have no country, then they are ignored', async () => {
      jest
        .spyOn(stripe.tax.registrations, 'list')
        .mockReturnValue(asAsyncIterable([{ country: undefined, country_options: {} }]) as any);

      await stripeAdapter.syncTaxRegistrations();

      expect(stripeAdapter.taxRegistrations.size).toBe(0);
    });
  });

  describe('Should calculate taxes', () => {
    afterEach(() => {
      stripeAdapter.taxRegistrations = new Set<string>();
    });

    test('When the country is registered, then it returns true (case-insensitive)', () => {
      stripeAdapter.taxRegistrations = new Set(['ES']);

      expect(stripeAdapter.shouldCalculateTax('ES')).toBe(true);
      expect(stripeAdapter.shouldCalculateTax('es')).toBe(true);
    });

    test('When the country is not registered, then it returns false', () => {
      stripeAdapter.taxRegistrations = new Set(['ES']);

      expect(stripeAdapter.shouldCalculateTax('CN')).toBe(false);
    });

    test('When the country is missing, then it returns false', () => {
      stripeAdapter.taxRegistrations = new Set(['ES']);

      expect(stripeAdapter.shouldCalculateTax(undefined)).toBe(false);
      expect(stripeAdapter.shouldCalculateTax(null)).toBe(false);
    });
  });

  describe('Should calculate taxes for customer', () => {
    afterEach(() => {
      stripeAdapter.taxRegistrations = new Set<string>();
    });

    test("When the customer's country is registered, then it returns true", async () => {
      stripeAdapter.taxRegistrations = new Set(['ES']);
      jest
        .spyOn(stripe.customers, 'retrieve')
        .mockResolvedValue(getCustomer({ address: { country: 'ES' } as any }) as Stripe.Response<Stripe.Customer>);

      await expect(stripeAdapter.shouldCalculateTaxForCustomer('cus_test')).resolves.toBe(true);
    });

    test("When the customer's country is not registered, then it returns false", async () => {
      stripeAdapter.taxRegistrations = new Set(['ES']);
      jest
        .spyOn(stripe.customers, 'retrieve')
        .mockResolvedValue(getCustomer({ address: { country: 'CN' } as any }) as Stripe.Response<Stripe.Customer>);

      await expect(stripeAdapter.shouldCalculateTaxForCustomer('cus_test')).resolves.toBe(false);
    });
  });

  describe('Getting the customers with an email', () => {
    test('When several customers share the email, then all of them are returned', async () => {
      const customers = [getCustomer({ id: 'cus_first' }), getCustomer({ id: 'cus_second' })];
      jest
        .spyOn(stripe.customers, 'list')
        .mockReturnValue(
          Object.assign(Promise.resolve({ data: customers }), { autoPagingToArray: async () => customers }) as any,
        );

      const customerIds = await stripeAdapter.getCustomerIdsByEmail('shared@internxt.com');

      expect(customerIds).toStrictEqual(['cus_first', 'cus_second']);
    });
  });

  describe('Getting the paid invoices of a customer', () => {
    const lifetimePrice = getPrice({
      id: 'price_lifetime',
      product: 'prod_lifetime',
      metadata: { planType: ' one_time', maxSpaceBytes: '1000' },
    });
    const lifetimeInvoice = (params: Parameters<typeof getInvoice>[0]) =>
      getInvoice({
        id: 'in_lifetime',
        status: 'paid',
        lines: { data: [{ pricing: { price_details: { price: 'price_lifetime', product: 'prod_lifetime' } } }] },
        ...params,
      });
    const mockInvoices = (invoices: Stripe.Invoice[]) => {
      jest
        .spyOn(stripe.invoices, 'list')
        .mockReturnValue(
          Object.assign(Promise.resolve({ data: invoices }), { autoPagingToArray: async () => invoices }) as any,
        );
      jest.spyOn(stripe.prices, 'retrieve').mockResolvedValue(lifetimePrice as any);
    };

    test('When the charge of a paid invoice is recorded in its metadata, then that charge identifies its payment', async () => {
      mockInvoices([
        lifetimeInvoice({
          metadata: { chargeId: 'ch_from_metadata' },
          payments: { data: [{ status: 'paid', payment: { type: 'payment_intent', payment_intent: 'pi_card' } }] },
        }),
      ]);

      const invoices = await stripeAdapter.getPaidInvoices('cus_lifetime');

      expect(invoices).toStrictEqual([
        {
          id: 'in_lifetime',
          productId: 'prod_lifetime',
          planType: 'one_time',
          maxSpaceBytes: 1000,
          chargeId: 'ch_from_metadata',
          paymentIntentId: 'pi_card',
        },
      ]);
    });

    test('When an invoice was marked as paid outside Stripe, then it has no charge even if its metadata names one', async () => {
      mockInvoices([
        lifetimeInvoice({
          metadata: { chargeId: 'ch_from_metadata' },
          payments: { data: [{ status: 'paid', payment: { type: 'payment_record', payment_record: 'pr_license' } }] },
        }),
      ]);

      const [invoice] = await stripeAdapter.getPaidInvoices('cus_lifetime');

      expect(invoice.chargeId).toBeUndefined();
    });

    test('When a paid invoice was paid with a direct charge, then that charge identifies its payment', async () => {
      mockInvoices([
        lifetimeInvoice({ payments: { data: [{ status: 'paid', payment: { type: 'charge', charge: 'ch_direct' } }] } }),
      ]);

      const [invoice] = await stripeAdapter.getPaidInvoices('cus_lifetime');

      expect(invoice.chargeId).toBe('ch_direct');
    });
  });

  describe('Getting the storage of a price', () => {
    test('When the price sets its storage, then the storage and the product of the price are returned', async () => {
      jest
        .spyOn(stripe.prices, 'retrieve')
        .mockResolvedValue(getPrice({ product: 'prod_storage', metadata: { maxSpaceBytes: '2000' } }) as any);

      const priceStorage = await stripeAdapter.getPriceStorage('price_storage');

      expect(priceStorage).toStrictEqual({ productId: 'prod_storage', maxSpaceBytes: 2000 });
    });

    test('When the price does not set its storage, then no valid storage is returned', async () => {
      jest
        .spyOn(stripe.prices, 'retrieve')
        .mockResolvedValue(getPrice({ product: 'prod_without_storage', metadata: {} }) as any);

      const { maxSpaceBytes } = await stripeAdapter.getPriceStorage('price_without_storage');

      expect(maxSpaceBytes).toBeNaN();
    });
  });

  describe('Checking the status of a charge', () => {
    test('When the payment was made outside Stripe, then there is no charge to check', async () => {
      const status = await stripeAdapter.getChargeStatus({ chargeId: undefined, paymentIntentId: undefined });

      expect(status).toBeNull();
    });

    test('When the charge of a payment was refunded, then its status says so', async () => {
      jest.spyOn(stripe.charges, 'retrieve').mockResolvedValue({ refunded: true, disputed: false } as any);

      const status = await stripeAdapter.getChargeStatus({ chargeId: 'ch_refunded' });

      expect(status).toStrictEqual({ refunded: true, disputed: false });
    });
  });
});
