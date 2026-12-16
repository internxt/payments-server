import dayjs from 'dayjs';
import { UserType } from '../../../src/core/users/User';
import {
  getCharge,
  getCoupon,
  getCreatedSubscription,
  getCustomer,
  getInvoice,
  getPaymentIntent,
  getPaymentIntentResponse,
  getPaymentMethod,
  getPrice,
  getPrices,
  getProduct,
  getPromoCode,
  getPromotionCodeResponse,
  getSubscription,
  getUser,
  newTier,
} from '../fixtures';
import { BadRequestError, NotFoundError } from '../../../src/errors/Errors';
import { RenewalPeriod } from '../../../src/types/subscription';
import { createTestServices } from '../helpers/services-factory';
import Stripe from 'stripe';
import {
  getCustomerEntity,
  getInvoiceEntity,
  getInvoiceItemsEntity,
  getPriceEntity,
  getSubscriptionEntity,
} from '../entity.fixtures';
import {
  ClientSecretNotFoundError,
  PaymentMethodNotFoundError,
  SubscriptionNotEligibleForEarlyChargeError,
  NotFoundSubscriptionError,
  InvalidTaxIdError,
  CommitmentPlanChangeError,
  PlanChangePaymentDeclinedError,
} from '../../../src/errors/PaymentErrors';

describe('Payments Service tests', () => {
  const { paymentService, stripe, stripeAdapter, stripeProvider, tiersRepository, usersTiersRepository } =
    createTestServices();

  beforeEach(() => {
    jest.clearAllMocks();
    jest.restoreAllMocks();
  });

  describe('Fetching the promotion code object', () => {
    it('When requesting the Promotion Code with the correct params, then returns the promoCodeId, name, amount off and/or discount off', async () => {
      const mockedPromoCode = getPromotionCodeResponse();
      const mockedPrices = getPrices();
      const mockedCoupon = getCoupon();

      const existingSubscription = mockedPrices.subscription.exists;
      const promoCode = mockedCoupon.code;

      const customerCreatedSpy = jest
        .spyOn(paymentService, 'getPromotionCodeByName')
        .mockImplementation(() => Promise.resolve(mockedPromoCode));

      const promotionCode = await paymentService.getPromotionCodeByName(existingSubscription, promoCode);

      expect(customerCreatedSpy).toHaveBeenCalledWith(existingSubscription, promoCode);
      expect(promotionCode).toEqual(mockedPromoCode);
    });
  });

  describe('Creating a subscription', () => {
    const mockSubscriptionCreation = (createdSubscription: Partial<Stripe.Subscription>) => {
      jest
        .spyOn(stripe.prices, 'retrieve')
        .mockResolvedValue(getPrice({ product: getProduct({ params: { metadata: {} } }) }) as any);
      jest.spyOn(stripe.subscriptions, 'list').mockResolvedValue({ data: [] } as any);
      return jest
        .spyOn(stripe.subscriptions, 'create')
        .mockResolvedValue({ id: 'sub_new', ...createdSubscription } as any);
    };

    test('When the subscription needs a payment, then the secret and the id of that payment are returned', async () => {
      mockSubscriptionCreation({
        pending_setup_intent: null,
        latest_invoice: {
          confirmation_secret: { client_secret: 'pi_secret', type: 'payment_intent' },
          payments: { data: [{ payment: { type: 'payment_intent', payment_intent: 'pi_new' } }] },
        } as Stripe.Invoice,
      });

      const subscription = await paymentService.createSubscription({ customerId: 'cus_test', priceId: 'price_new' });

      expect(subscription).toStrictEqual({
        type: 'payment',
        clientSecret: 'pi_secret',
        subscriptionId: 'sub_new',
        paymentIntentId: 'pi_new',
      });
    });

    test('When a subscription is created, then it keeps the classic billing so prorations are calculated as before', async () => {
      const createSubscriptionSpy = mockSubscriptionCreation({
        pending_setup_intent: null,
        latest_invoice: {} as Stripe.Invoice,
      });

      await paymentService.createSubscription({ customerId: 'cus_test', priceId: 'price_new' });

      expect(createSubscriptionSpy).toHaveBeenCalledWith(
        expect.objectContaining({ billing_mode: { type: 'classic' } }),
      );
    });

    test('When a subscription is created with tracking metadata, then only that metadata is sent to Stripe', async () => {
      const createSubscriptionSpy = mockSubscriptionCreation({
        pending_setup_intent: null,
        latest_invoice: {} as Stripe.Invoice,
      });

      await paymentService.createSubscription({
        customerId: 'cus_test',
        priceId: 'price_new',
        metadata: { gclid: 'gclid_123' },
      });

      expect(createSubscriptionSpy).toHaveBeenCalledWith(expect.objectContaining({ metadata: { gclid: 'gclid_123' } }));
    });

    test('When a subscription is created without metadata, then no metadata is sent to Stripe', async () => {
      const createSubscriptionSpy = mockSubscriptionCreation({
        pending_setup_intent: null,
        latest_invoice: {} as Stripe.Invoice,
      });

      await paymentService.createSubscription({ customerId: 'cus_test', priceId: 'price_new' });

      const [subscriptionParams] = createSubscriptionSpy.mock.calls[0];
      expect(subscriptionParams?.metadata).toBeUndefined();
    });

    test('When the subscription starts without a payment, then the secret to save the payment method is returned', async () => {
      mockSubscriptionCreation({ pending_setup_intent: { client_secret: 'seti_secret' } as Stripe.SetupIntent });

      const subscription = await paymentService.createSubscription({ customerId: 'cus_test', priceId: 'price_new' });

      expect(subscription).toStrictEqual({ type: 'setup', clientSecret: 'seti_secret', subscriptionId: 'sub_new' });
    });

    it('When trying to create a business subscription, then an error is thrown', async () => {
      const mockedCreateSubscription = getCreatedSubscription();
      const mockedPrice = getPrice({
        product: {
          metadata: {
            type: 'business',
          },
        } as any,
      });

      jest.spyOn(stripe.prices, 'retrieve').mockResolvedValue(mockedPrice as any);

      await expect(
        paymentService.createSubscription({
          customerId: mockedCreateSubscription.customer as string,
          priceId: mockedCreateSubscription.items.data[0].price.id,
          promoCodeId: (
            (mockedCreateSubscription.discounts[0] as Stripe.Discount)?.promotion_code as Stripe.PromotionCode
          ).code,
        }),
      ).rejects.toThrow(BadRequestError);
    });
  });

  describe('Attaching a tax id to a customer', () => {
    const customerId = 'cus_123';
    const invalidTaxIdError = Object.assign(new Error('invalid'), { raw: { code: 'tax_id_invalid' } });

    it('When the first tax id type is rejected as invalid, then it retries with the next type of the country', async () => {
      const attachSpy = jest
        .spyOn(paymentService, 'attachTaxIdToCustomer')
        .mockRejectedValueOnce(invalidTaxIdError)
        .mockResolvedValueOnce(undefined);

      await paymentService.getVatIdAndAttachTaxIdToCustomer(customerId, 'ES', '18174206C');

      expect(attachSpy).toHaveBeenNthCalledWith(1, customerId, '18174206C', 'eu_vat');
      expect(attachSpy).toHaveBeenNthCalledWith(2, customerId, '18174206C', 'es_cif');
    });

    it('When every tax id type of the country is rejected as invalid, then an invalid tax id error is thrown', async () => {
      jest.spyOn(paymentService, 'attachTaxIdToCustomer').mockRejectedValue(invalidTaxIdError);

      await expect(paymentService.getVatIdAndAttachTaxIdToCustomer(customerId, 'ES', '123')).rejects.toThrow(
        InvalidTaxIdError,
      );
    });

    it('When the first tax id type is accepted, then no other type is tried', async () => {
      const attachSpy = jest.spyOn(paymentService, 'attachTaxIdToCustomer').mockResolvedValue(undefined);

      await paymentService.getVatIdAndAttachTaxIdToCustomer(customerId, 'ES', 'ESB12345678');

      expect(attachSpy).toHaveBeenCalledTimes(1);
    });

    it('When attaching fails for a reason other than an invalid tax id, then the error is propagated without retrying', async () => {
      const stripeError = new Error('rate limited');
      const attachSpy = jest.spyOn(paymentService, 'attachTaxIdToCustomer').mockRejectedValue(stripeError);

      await expect(paymentService.getVatIdAndAttachTaxIdToCustomer(customerId, 'ES', '18174206C')).rejects.toBe(
        stripeError,
      );
      expect(attachSpy).toHaveBeenCalledTimes(1);
    });
  });

  describe('Creating an invoice', () => {
    test('When trying to create an invoice with the correct params, then it is successfully created', async () => {
      const mockedPaymentIntent = getPaymentIntentResponse({ type: 'fiat' });
      const mockedInvoice = getInvoice({
        discounts: [
          {
            promotion_code: {
              code: 'mockedPromoCode',
            },
          },
        ],
      });

      const paymentIntentPayload = {
        customerId: mockedInvoice.customer as string,
        priceId: mockedInvoice.lines.data[0].pricing?.price_details?.price as string,
        currency: mockedInvoice.currency,
        promoCodeId: ((mockedInvoice.discounts[0] as Stripe.Discount)?.promotion_code as Stripe.PromotionCode).code,
      };

      const paymentIntentSpy = jest
        .spyOn(paymentService, 'createInvoice')
        .mockImplementation(() => Promise.resolve(mockedPaymentIntent));

      const paymentIntent = await paymentService.createInvoice(paymentIntentPayload);
      expect(paymentIntentSpy).toHaveBeenCalledWith(paymentIntentPayload);
      expect(paymentIntent).toStrictEqual(mockedPaymentIntent);
    });
  });

  describe('Creating a user invoice for one time payment products', () => {
    test('When fetching the Payment Intent customer with the correct payload, then returns the client secret', async () => {
      const mockedPaymentIntent = getPaymentIntentResponse({
        type: 'fiat',
      });
      const mockedInvoice = getInvoice({
        lines: {
          data: [
            {
              pricing: {
                price_details: {
                  price: 'mockedPriceId',
                },
              },
              currency: 'eur',
            },
          ],
        },
        payments: {
          data: [
            {
              payment: {
                payment_intent: mockedPaymentIntent.id,
              },
            },
          ],
        },
        confirmation_secret: {
          client_secret: mockedPaymentIntent.clientSecret as string,
        },
      });
      jest
        .spyOn(stripe.invoices, 'create')
        .mockResolvedValueOnce(mockedInvoice as unknown as Stripe.Response<Stripe.Invoice>);
      jest
        .spyOn(stripe.invoiceItems, 'create')
        .mockResolvedValueOnce(mockedInvoice.lines.data[0] as unknown as Stripe.Response<Stripe.InvoiceItem>);
      jest
        .spyOn(stripe.invoices, 'retrieve')
        .mockResolvedValueOnce(mockedInvoice as unknown as Stripe.Response<Stripe.Invoice>);
      jest
        .spyOn(stripe.invoices, 'finalizeInvoice')
        .mockResolvedValueOnce(mockedInvoice as unknown as Stripe.Response<Stripe.Invoice>);
      jest.spyOn(stripe.paymentIntents, 'retrieve').mockResolvedValueOnce({
        ...(mockedPaymentIntent as unknown as Stripe.Response<Stripe.PaymentIntent>),
        client_secret: mockedPaymentIntent.clientSecret as string,
      });

      const paymentIntent = await paymentService.createInvoice({
        customerId: mockedInvoice.customer as string,
        priceId: mockedInvoice.lines.data[0].pricing?.price_details?.price as string,
        currency: mockedInvoice.lines.data[0].currency as string,
      });

      expect(paymentIntent).toStrictEqual({
        clientSecret: mockedPaymentIntent.clientSecret,
        id: mockedPaymentIntent.id,
        type: 'fiat',
      });
    });

    test('When the invoice is created and marked as paid, then it returns the invoice status', async () => {
      const mockedInvoice = getInvoice({
        status: 'paid',
        lines: {
          data: [
            {
              pricing: {
                price_details: {
                  price: 'mockedPriceId',
                },
              },
              currency: 'eur',
            },
          ],
        },
      });

      const mockedPaymentIntent = getPaymentIntentResponse({
        clientSecret: '',
        id: '',
        invoiceStatus: 'paid',
        type: 'fiat',
      });

      jest
        .spyOn(stripe.invoices, 'create')
        .mockResolvedValueOnce(mockedInvoice as unknown as Stripe.Response<Stripe.Invoice>);
      jest
        .spyOn(stripe.invoiceItems, 'create')
        .mockResolvedValueOnce(mockedInvoice.lines.data[0] as unknown as Stripe.Response<Stripe.InvoiceItem>);
      jest
        .spyOn(stripe.invoices, 'retrieve')
        .mockResolvedValueOnce(mockedInvoice as unknown as Stripe.Response<Stripe.Invoice>);
      jest
        .spyOn(stripe.invoices, 'finalizeInvoice')
        .mockResolvedValueOnce(mockedInvoice as unknown as Stripe.Response<Stripe.Invoice>);
      jest.spyOn(stripe.paymentIntents, 'retrieve').mockResolvedValueOnce({
        ...(mockedPaymentIntent as unknown as Stripe.Response<Stripe.PaymentIntent>),
      });

      const paymentIntent = await paymentService.createInvoice({
        customerId: mockedInvoice.customer as string,
        priceId: mockedInvoice.lines.data[0].pricing?.price_details?.price as string,
        currency: mockedInvoice.lines.data[0].currency as string,
      });

      expect(paymentIntent).toEqual(mockedPaymentIntent);
    });

    test('When the buyer comes from a Google Ads click, then the click ID is saved in the invoice item metadata', async () => {
      const mockedPaymentIntent = getPaymentIntentResponse({ type: 'fiat' });
      const mockedInvoice = getInvoice({
        lines: {
          data: [
            {
              pricing: {
                price_details: {
                  price: 'mockedPriceId',
                },
              },
              currency: 'eur',
            },
          ],
        },
        payments: {
          data: [
            {
              payment: {
                payment_intent: mockedPaymentIntent.id,
              },
            },
          ],
        },
        confirmation_secret: {
          client_secret: mockedPaymentIntent.clientSecret as string,
        },
      });

      jest
        .spyOn(stripe.invoices, 'create')
        .mockResolvedValueOnce(mockedInvoice as unknown as Stripe.Response<Stripe.Invoice>);
      const invoiceItemsCreateSpy = jest
        .spyOn(stripe.invoiceItems, 'create')
        .mockResolvedValueOnce(mockedInvoice.lines.data[0] as unknown as Stripe.Response<Stripe.InvoiceItem>);
      jest.spyOn(stripeProvider.prices, 'getById').mockResolvedValueOnce(getPriceEntity({ id: 'mockedPriceId' }));
      jest
        .spyOn(stripe.invoices, 'retrieve')
        .mockResolvedValueOnce(mockedInvoice as unknown as Stripe.Response<Stripe.Invoice>);
      jest
        .spyOn(stripe.invoices, 'finalizeInvoice')
        .mockResolvedValueOnce(mockedInvoice as unknown as Stripe.Response<Stripe.Invoice>);
      jest.spyOn(stripe.paymentIntents, 'retrieve').mockResolvedValueOnce({
        ...(mockedPaymentIntent as unknown as Stripe.Response<Stripe.PaymentIntent>),
        client_secret: mockedPaymentIntent.clientSecret as string,
      });

      await paymentService.createInvoice({
        customerId: mockedInvoice.customer as string,
        priceId: 'mockedPriceId',
        currency: 'eur',
        gclid: 'gclid_123',
      });

      expect(invoiceItemsCreateSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          metadata: { gclid: 'gclid_123' },
        }),
      );
    });

    test('When an INR lifetime invoice exceeds the UPI cap, then UPI is removed before finalizing it', async () => {
      const mockedInvoice = getInvoice({
        total: 15000000,
        lines: {
          data: [
            {
              pricing: {
                price_details: {
                  price: 'mockedPriceId',
                },
              },
              currency: 'inr',
            },
          ],
        },
      });
      const mockedPaymentIntent = getPaymentIntentResponse({});
      const mockedFinalizedInvoice = getInvoice({
        payments: {
          data: [
            {
              payment: {
                payment_intent: mockedPaymentIntent.id,
              },
            },
          ],
        },
        confirmation_secret: {
          client_secret: mockedPaymentIntent.clientSecret as string,
        },
      });

      jest
        .spyOn(stripe.invoices, 'create')
        .mockResolvedValueOnce(mockedInvoice as unknown as Stripe.Response<Stripe.Invoice>);
      jest
        .spyOn(stripe.invoiceItems, 'create')
        .mockResolvedValueOnce(mockedInvoice.lines.data[0] as unknown as Stripe.Response<Stripe.InvoiceItem>);
      jest
        .spyOn(stripe.invoices, 'retrieve')
        .mockResolvedValueOnce(mockedInvoice as unknown as Stripe.Response<Stripe.Invoice>);
      const updateSpy = jest
        .spyOn(stripe.invoices, 'update')
        .mockResolvedValueOnce(mockedInvoice as unknown as Stripe.Response<Stripe.Invoice>);
      jest
        .spyOn(stripe.invoices, 'finalizeInvoice')
        .mockResolvedValueOnce(mockedFinalizedInvoice as unknown as Stripe.Response<Stripe.Invoice>);
      jest.spyOn(stripe.paymentIntents, 'retrieve').mockResolvedValueOnce({
        ...(mockedPaymentIntent as unknown as Stripe.Response<Stripe.PaymentIntent>),
        client_secret: mockedPaymentIntent.clientSecret as string,
      });

      await paymentService.createInvoice({
        customerId: mockedInvoice.customer as string,
        priceId: 'mockedPriceId',
        currency: 'inr',
      });

      expect(updateSpy).toHaveBeenCalledWith(mockedInvoice.id, {
        payment_settings: { payment_method_types: ['card'] },
      });
    });
  });

  describe('Get User default payment method', () => {
    const mockProvider = {
      paymentMethods: {
        list: jest.fn(),
      },
      customers: {
        retrieve: jest.fn(),
      },
    };
    const mockGetActiveSubscriptions = jest.fn();

    const { id: customerId } = getUser();

    beforeEach(() => {
      jest.clearAllMocks();
    });

    it('when user is lifetime individual, then returns the payment method', async () => {
      const mockedPaymentMethod = getPaymentMethod();
      const mockPaymentMethods = [{ ...mockedPaymentMethod }];
      mockProvider.paymentMethods.list.mockResolvedValue({ data: mockPaymentMethods });

      const result = await paymentService.getDefaultPaymentMethod.call(
        { provider: mockProvider, getActiveSubscriptions: mockGetActiveSubscriptions },
        customerId,
        true,
        UserType.Individual,
      );

      expect(mockProvider.paymentMethods.list).toHaveBeenCalledWith({ customer: customerId });
      expect(result).toEqual(mockPaymentMethods[0]);
    });

    it('when no payment methods exist for lifetime individual user, then returns null', async () => {
      mockProvider.paymentMethods.list.mockResolvedValue({ data: [] });

      const result = await paymentService.getDefaultPaymentMethod.call(
        { provider: mockProvider, getActiveSubscriptions: mockGetActiveSubscriptions },
        customerId,
        true,
        UserType.Individual,
      );

      expect(mockProvider.paymentMethods.list).toHaveBeenCalledWith({ customer: customerId });
      expect(result).toBeNull();
    });

    it('when subscriptions exist with default payment method, then returns the default payment method', async () => {
      const mockedSubscription = getCreatedSubscription();
      const mockSubscriptions = [
        {
          ...mockedSubscription,
        },
      ];
      mockGetActiveSubscriptions.mockResolvedValue(mockSubscriptions);

      const result = await paymentService.getDefaultPaymentMethod.call(
        { provider: mockProvider, getActiveSubscriptions: mockGetActiveSubscriptions },
        customerId,
        false,
        UserType.Individual,
      );

      expect(mockGetActiveSubscriptions).toHaveBeenCalledWith(customerId);
      expect(result).toEqual(mockSubscriptions[0].default_payment_method);
    });

    it('when no active subscriptions exist, then returns null', async () => {
      mockGetActiveSubscriptions.mockResolvedValue([]);

      const result = await paymentService.getDefaultPaymentMethod.call(
        { provider: mockProvider, getActiveSubscriptions: mockGetActiveSubscriptions },
        customerId,
        false,
        UserType.Individual,
      );

      expect(mockGetActiveSubscriptions).toHaveBeenCalledWith(customerId);
      expect(result).toBeNull();
    });

    it('when no default payment method exists in subscriptions, then returns the default source', async () => {
      const mockedSubscription = getCreatedSubscription({
        default_payment_method: undefined,
      });
      const mockSubscriptions = [
        {
          ...mockedSubscription,
        },
      ];
      mockGetActiveSubscriptions.mockResolvedValue(mockSubscriptions);

      const result = await paymentService.getDefaultPaymentMethod.call(
        { provider: mockProvider, getActiveSubscriptions: mockGetActiveSubscriptions },
        customerId,
        false,
        UserType.Individual,
      );

      expect(mockGetActiveSubscriptions).toHaveBeenCalledWith(customerId);
      expect(result).toEqual(mockSubscriptions[0].default_source);
    });
  });

  describe('Get the Drive invoices', () => {
    const { id: customerId } = getCustomer();
    const { id: subscriptionId } = getCreatedSubscription();
    const mockPagination = { limit: 10, startingAfter: 'inv_123' };

    const mockStripeInvoices = (invoices: Stripe.Invoice[]) =>
      jest.spyOn(stripe.invoices, 'list').mockResolvedValue({ data: invoices } as any);

    const mockStripePrices = (prices: Stripe.Price[]) =>
      jest
        .spyOn(stripe.prices, 'retrieve')
        .mockImplementation(async (priceId: string) => prices.find((price) => price.id === priceId) as any);

    const planPrice = (type: string) => getPrice({ metadata: { maxSpaceBytes: '1099511627776', type } });

    const invoiceFor = (price: Stripe.Price) =>
      getInvoice({
        invoice_pdf: 'https://pay.stripe.com/invoice/pdf',
        lines: { data: [{ pricing: { price_details: { price: price.id, product: price.product as string } } }] },
      });

    const toDriveInvoice = (invoice: Stripe.Invoice, price: Stripe.Price) => ({
      id: invoice.id,
      created: invoice.created,
      pdf: invoice.invoice_pdf,
      bytesInPlan: price.metadata.maxSpaceBytes,
      product: price.product,
      total: invoice.total,
      currency: invoice.currency,
    });

    test('When an individual user requests their invoices, then their paid plan invoices are returned with the plan storage and product', async () => {
      const individualPrice = planPrice(UserType.Individual);
      const businessPrice = planPrice(UserType.Business);
      const individualInvoice = invoiceFor(individualPrice);
      const listInvoices = mockStripeInvoices([individualInvoice, invoiceFor(businessPrice)]);
      mockStripePrices([individualPrice, businessPrice]);

      const result = await paymentService.getDriveInvoices(customerId, mockPagination, UserType.Individual);

      expect(listInvoices).toHaveBeenCalledWith(expect.objectContaining({ customer: customerId, status: 'paid' }));
      expect(result).toStrictEqual([toDriveInvoice(individualInvoice, individualPrice)]);
    });

    test('When a business user requests their invoices, then only the business plan invoices are returned', async () => {
      const individualPrice = planPrice(UserType.Individual);
      const businessPrice = planPrice(UserType.Business);
      const businessInvoice = invoiceFor(businessPrice);
      mockStripeInvoices([invoiceFor(individualPrice), businessInvoice]);
      mockStripePrices([individualPrice, businessPrice]);

      const result = await paymentService.getDriveInvoices(customerId, mockPagination, UserType.Business);

      expect(result).toStrictEqual([toDriveInvoice(businessInvoice, businessPrice)]);
    });

    test('When the invoices of a subscription are requested, then all the invoices of that subscription are returned', async () => {
      const individualPrice = planPrice(UserType.Individual);
      const businessPrice = planPrice(UserType.Business);
      const individualInvoice = invoiceFor(individualPrice);
      const businessInvoice = invoiceFor(businessPrice);
      const listInvoices = mockStripeInvoices([individualInvoice, businessInvoice]);
      mockStripePrices([individualPrice, businessPrice]);

      const result = await paymentService.getDriveInvoices(
        customerId,
        mockPagination,
        UserType.Individual,
        subscriptionId,
      );

      expect(listInvoices).toHaveBeenCalledWith(expect.objectContaining({ subscription: subscriptionId }));
      expect(result).toStrictEqual([
        toDriveInvoice(individualInvoice, individualPrice),
        toDriveInvoice(businessInvoice, businessPrice),
      ]);
    });

    test('When several invoices are for the same plan, then the plan price is fetched only once', async () => {
      const price = planPrice(UserType.Individual);
      mockStripeInvoices([invoiceFor(price), invoiceFor(price), invoiceFor(price)]);
      const retrievePrice = mockStripePrices([price]);

      const result = await paymentService.getDriveInvoices(customerId, mockPagination, UserType.Individual);

      expect(result).toHaveLength(3);
      expect(retrievePrice).toHaveBeenCalledTimes(1);
    });

    test('When the user has no paid invoices, then an empty list is returned', async () => {
      mockStripeInvoices([]);

      const result = await paymentService.getDriveInvoices(customerId, mockPagination, UserType.Individual);

      expect(result).toStrictEqual([]);
    });

    test('When the invoices cannot be fetched, then the error is propagated', async () => {
      jest.spyOn(stripe.invoices, 'list').mockRejectedValue(new Error('Service error'));

      await expect(paymentService.getDriveInvoices(customerId, mockPagination, UserType.Individual)).rejects.toThrow(
        'Service error',
      );
    });
  });

  describe('Tax shown for a price', () => {
    const amount = 10000;

    test('When an anonymous consumer is located in an EU country, then the tax uses that country VAT rate', async () => {
      const tax = await paymentService.calculatePriceTax(amount, undefined, '75001', 'FR');

      expect(tax).toStrictEqual({ taxAmount: 2000, amountTotal: 12000 });
    });

    test('When the VAT rate has decimals, then the tax is rounded to the nearest cent', async () => {
      const tax = await paymentService.calculatePriceTax(999, undefined, '00100', 'FI');

      expect(tax).toStrictEqual({ taxAmount: 255, amountTotal: 1254 });
    });

    test('When a logged in consumer has an address in an EU country, then the tax uses the country of that address', async () => {
      const customer = getCustomer({ address: { ...getCustomer().address!, country: 'DE' }, tax_exempt: 'none' });
      jest.spyOn(stripe.customers, 'retrieve').mockResolvedValue(customer as Stripe.Response<Stripe.Customer>);

      const tax = await paymentService.calculatePriceTax(amount, customer.id, '75001', 'FR');

      expect(tax).toStrictEqual({ taxAmount: 1900, amountTotal: 11900 });
    });

    test('When the customer of a logged in user no longer exists, then the tax uses the given country', async () => {
      jest.spyOn(stripe.customers, 'retrieve').mockRejectedValue(
        new Stripe.errors.StripeInvalidRequestError({
          type: 'invalid_request_error',
          code: 'resource_missing',
          message: "No such customer: 'cus_missing'",
        }),
      );

      const tax = await paymentService.calculatePriceTax(amount, 'cus_missing', '75001', 'FR');

      expect(tax).toStrictEqual({ taxAmount: 2000, amountTotal: 12000 });
    });

    test('When the customer is a business with a tax ID, then no tax is returned', async () => {
      const customer = getCustomer({
        tax_exempt: 'none',
        tax_ids: { object: 'list', data: [{ id: 'txi_1' } as Stripe.TaxId], has_more: false, url: '' },
      });
      jest.spyOn(stripe.customers, 'retrieve').mockResolvedValue(customer as Stripe.Response<Stripe.Customer>);

      const tax = await paymentService.calculatePriceTax(amount, customer.id);

      expect(tax).toBeUndefined();
    });

    test('When the customer is tax exempt, then no tax is returned', async () => {
      const customer = getCustomer({ tax_exempt: 'reverse' });
      jest.spyOn(stripe.customers, 'retrieve').mockResolvedValue(customer as Stripe.Response<Stripe.Customer>);

      const tax = await paymentService.calculatePriceTax(amount, customer.id);

      expect(tax).toBeUndefined();
    });

    test('When the consumer is in a Spanish territory outside the EU VAT area, then no tax is returned', async () => {
      const tax = await paymentService.calculatePriceTax(amount, undefined, '38001', 'ES');

      expect(tax).toBeUndefined();
    });

    test('When the consumer is in a country outside the EU, then no tax is returned', async () => {
      const tax = await paymentService.calculatePriceTax(amount, undefined, 'SW1A', 'GB');

      expect(tax).toBeUndefined();
    });

    test('When the consumer location is unknown, then no tax is returned', async () => {
      const tax = await paymentService.calculatePriceTax(amount);

      expect(tax).toBeUndefined();
    });

    test('When the price tax is requested, then Stripe Tax is never called', async () => {
      const stripeTaxCalculation = jest.spyOn(stripe.tax.calculations, 'create');

      await paymentService.calculatePriceTax(amount, undefined, 'SW1A', 'GB');
      await paymentService.calculatePriceTax(amount, undefined, '38001', 'ES');
      await paymentService.calculatePriceTax(amount, undefined, '75001', 'FR');

      expect(stripeTaxCalculation).not.toHaveBeenCalled();
    });
  });

  describe('Final prices of a product', () => {
    const monthlyPrice = {
      id: 'price_monthly',
      productId: 'prod_premium',
      type: 'recurring' as const,
      interval: 'month' as const,
      commitmentPlan: true,
      amount: 10,
      currency: 'eur',
    };

    beforeEach(() => {
      jest
        .spyOn(stripeAdapter, 'shouldCalculateTax')
        .mockImplementation((country) => ['ES', 'DE', 'FR'].includes(country ?? ''));
    });

    test('When the country has no tax registration, then the prices have no tax', async () => {
      const [price] = await paymentService.getPricesWithTaxes({
        productId: 'prod_premium',
        prices: [monthlyPrice],
        country: 'IT',
      });

      expect(price).toStrictEqual({ ...monthlyPrice, tax: 0, amountWithTax: 10 });
    });

    test('When a logged in consumer sends a country without tax registration, then the prices use the VAT of their address', async () => {
      const customer = getCustomer({ address: { ...getCustomer().address!, country: 'ES' }, tax_exempt: 'none' });
      jest.spyOn(stripe.customers, 'retrieve').mockResolvedValue(customer as Stripe.Response<Stripe.Customer>);

      const [price] = await paymentService.getPricesWithTaxes({
        productId: 'prod_premium',
        prices: [monthlyPrice],
        customerId: customer.id,
        country: 'IT',
      });

      expect(price).toStrictEqual({ ...monthlyPrice, tax: 2.1, amountWithTax: 12.1 });
    });

    test('When a logged in consumer does not send a country, then the prices use the VAT of their address', async () => {
      const customer = getCustomer({ address: { ...getCustomer().address!, country: 'ES' }, tax_exempt: 'none' });
      jest.spyOn(stripe.customers, 'retrieve').mockResolvedValue(customer as Stripe.Response<Stripe.Customer>);

      const [price] = await paymentService.getPricesWithTaxes({
        productId: 'prod_premium',
        prices: [monthlyPrice],
        customerId: customer.id,
      });

      expect(price).toStrictEqual({ ...monthlyPrice, tax: 2.1, amountWithTax: 12.1 });
    });

    test('When the customer of a logged in user no longer exists, then the prices use the VAT of the given country', async () => {
      jest.spyOn(stripe.customers, 'retrieve').mockRejectedValue(
        new Stripe.errors.StripeInvalidRequestError({
          type: 'invalid_request_error',
          code: 'resource_missing',
          message: "No such customer: 'cus_missing'",
        }),
      );

      const [price] = await paymentService.getPricesWithTaxes({
        productId: 'prod_premium',
        prices: [monthlyPrice],
        customerId: 'cus_missing',
        country: 'ES',
      });

      expect(price).toStrictEqual({ ...monthlyPrice, tax: 2.1, amountWithTax: 12.1 });
    });

    test('When reading the customer fails for another reason, then the error is not hidden', async () => {
      const stripeError = new Stripe.errors.StripeAPIError({ type: 'api_error', message: 'Stripe is down' });
      jest.spyOn(stripe.customers, 'retrieve').mockRejectedValue(stripeError);

      await expect(
        paymentService.getPricesWithTaxes({
          productId: 'prod_premium',
          prices: [monthlyPrice],
          customerId: 'cus_123',
          country: 'ES',
        }),
      ).rejects.toThrow(stripeError);
    });

    test('When a logged in consumer has an address in an EU country, then the prices use the VAT of that address', async () => {
      const customer = getCustomer({ address: { ...getCustomer().address!, country: 'DE' }, tax_exempt: 'none' });
      jest.spyOn(stripe.customers, 'retrieve').mockResolvedValue(customer as Stripe.Response<Stripe.Customer>);

      const [price] = await paymentService.getPricesWithTaxes({
        productId: 'prod_premium',
        prices: [monthlyPrice],
        customerId: customer.id,
        country: 'FR',
      });

      expect(price).toStrictEqual({ ...monthlyPrice, tax: 1.9, amountWithTax: 11.9 });
    });

    test('When the customer is a business with a tax ID, then the prices have no tax', async () => {
      const customer = getCustomer({
        tax_exempt: 'none',
        tax_ids: { object: 'list', data: [{ id: 'txi_1' } as Stripe.TaxId], has_more: false, url: '' },
      });
      jest.spyOn(stripe.customers, 'retrieve').mockResolvedValue(customer as Stripe.Response<Stripe.Customer>);

      const [price] = await paymentService.getPricesWithTaxes({
        productId: 'prod_premium',
        prices: [monthlyPrice],
        customerId: customer.id,
        country: 'ES',
      });

      expect(price).toStrictEqual({ ...monthlyPrice, tax: 0, amountWithTax: 10 });
    });

    test('When several prices are calculated for a logged in consumer, then the customer is read only once', async () => {
      const customer = getCustomer({ tax_exempt: 'none' });
      const retrieveSpy = jest
        .spyOn(stripe.customers, 'retrieve')
        .mockResolvedValue(customer as Stripe.Response<Stripe.Customer>);

      await paymentService.getPricesWithTaxes({
        productId: 'prod_premium',
        prices: [monthlyPrice, { ...monthlyPrice, id: 'price_yearly', interval: 'year', amount: 100 }],
        customerId: customer.id,
        country: 'ES',
      });

      expect(retrieveSpy).toHaveBeenCalledTimes(1);
    });

    test('When a price has no amount, then it is returned without a final amount', async () => {
      const [price] = await paymentService.getPricesWithTaxes({
        productId: 'prod_premium',
        prices: [{ ...monthlyPrice, amount: undefined }],
        country: 'ES',
      });

      expect(price).toStrictEqual({ ...monthlyPrice, amount: undefined, tax: 0 });
    });

    describe('With a promo code', () => {
      const cheapPrice = { ...monthlyPrice, amount: 0.99 };

      const mockPromoCodeCoupon = (coupon: Partial<Stripe.Coupon>) => {
        const promoCode = getPromoCode();
        jest.spyOn(stripe.promotionCodes, 'list').mockResolvedValue({
          data: [
            {
              ...promoCode,
              promotion: {
                type: 'coupon',
                coupon: { ...(promoCode.promotion.coupon as Stripe.Coupon), applies_to: undefined, ...coupon },
              },
            },
          ],
        } as unknown as Stripe.Response<Stripe.ApiList<Stripe.PromotionCode>>);
      };

      test('When the percent off leaves a fraction of a cent, then the discount is rounded to the nearest cent like Stripe does', async () => {
        mockPromoCodeCoupon({ percent_off: 33, amount_off: null, currency: null });

        const [price] = await paymentService.getPricesWithTaxes({
          productId: 'prod_premium',
          prices: [cheapPrice],
          promoCodeName: 'PERCENT33',
          country: 'IT',
        });

        expect(price.amountWithTax).toBe(0.66);
      });

      test('When the percent off leaves exactly half a cent, then the discount is rounded up like Stripe does', async () => {
        mockPromoCodeCoupon({ percent_off: 50, amount_off: null, currency: null });

        const [price] = await paymentService.getPricesWithTaxes({
          productId: 'prod_premium',
          prices: [{ ...monthlyPrice, amount: 0.97 }],
          promoCodeName: 'HALF',
          country: 'IT',
        });

        expect(price.amountWithTax).toBe(0.48);
      });

      test('When the percent off has decimals and lands exactly on half a cent, then the discount is rounded up like Stripe does', async () => {
        mockPromoCodeCoupon({ percent_off: 1.14, amount_off: null, currency: null });

        const [price] = await paymentService.getPricesWithTaxes({
          productId: 'prod_premium',
          prices: [{ ...monthlyPrice, amount: 25 }],
          promoCodeName: 'DECIMALS',
          country: 'IT',
        });

        expect(price.amountWithTax).toBe(24.71);
      });

      test('When the prices come in different currencies, then each one gets the amount off of its own currency', async () => {
        mockPromoCodeCoupon({
          percent_off: null,
          amount_off: 50,
          currency: 'eur',
          currency_options: { usd: { amount_off: 30 } },
        });

        const prices = await paymentService.getPricesWithTaxes({
          productId: 'prod_premium',
          prices: [cheapPrice, { ...cheapPrice, id: 'price_usd', currency: 'usd' }],
          promoCodeName: 'MINUS50CENTS',
          country: 'IT',
        });

        expect(prices.map(({ amountWithTax }) => amountWithTax)).toStrictEqual([0.49, 0.69]);
      });

      test('When the product has no prices and the promo code is not valid for it, then the promo code is still rejected', async () => {
        mockPromoCodeCoupon({ applies_to: { products: ['prod_other'] } });

        await expect(
          paymentService.getPricesWithTaxes({
            productId: 'prod_premium',
            prices: [],
            promoCodeName: 'OTHERPRODUCT',
            country: 'IT',
          }),
        ).rejects.toThrow(BadRequestError);
      });

      test('When the amount off is in the currency of the prices, then that amount is taken off', async () => {
        mockPromoCodeCoupon({ percent_off: null, amount_off: 50, currency: 'eur' });

        const [price] = await paymentService.getPricesWithTaxes({
          productId: 'prod_premium',
          prices: [cheapPrice],
          promoCodeName: 'MINUS50CENTS',
          country: 'IT',
        });

        expect(price.amountWithTax).toBe(0.49);
      });

      test('When the amount off has its own amount for the currency of the prices, then that amount is taken off', async () => {
        mockPromoCodeCoupon({
          percent_off: null,
          amount_off: 50,
          currency: 'eur',
          currency_options: { usd: { amount_off: 30 } },
        });

        const [price] = await paymentService.getPricesWithTaxes({
          productId: 'prod_premium',
          prices: [{ ...cheapPrice, currency: 'usd' }],
          promoCodeName: 'MINUS50CENTS',
          country: 'IT',
        });

        expect(price.amountWithTax).toBe(0.69);
      });

      test('When the amount off has no amount for the currency of the prices, then the promo code is rejected as Stripe would', async () => {
        mockPromoCodeCoupon({ percent_off: null, amount_off: 50, currency: 'eur' });

        await expect(
          paymentService.getPricesWithTaxes({
            productId: 'prod_premium',
            prices: [{ ...cheapPrice, currency: 'usd' }],
            promoCodeName: 'EUROSONLY',
            country: 'IT',
          }),
        ).rejects.toThrow(BadRequestError);
      });
    });
  });

  describe('Get Promotion Code', () => {
    describe('Get active promotion code by name', () => {
      it('When the promotion code is active, then it returns the correct promo code', async () => {
        const mockedPromoCode = getPromoCode();
        jest.spyOn(stripe.promotionCodes, 'list').mockResolvedValue({
          data: [mockedPromoCode],
          has_more: false,
          url: '',
          lastResponse: {} as any,
          object: 'list',
        });

        const promoCode = await paymentService.getPromoCode({ promoCodeName: mockedPromoCode.code });

        expect(promoCode).toStrictEqual(mockedPromoCode);
        expect(promoCode.active).toBeTruthy();
      });

      it('When the promotion code is not active, then an error indicating so is thrown', async () => {
        const mockedPromoCode = getPromoCode({
          active: false,
        });
        jest.spyOn(stripe.promotionCodes, 'list').mockResolvedValue({
          data: [mockedPromoCode],
          has_more: false,
          url: '',
          lastResponse: {} as any,
          object: 'list',
        });

        await expect(paymentService.getPromoCode({ promoCodeName: mockedPromoCode.code })).rejects.toThrow(
          NotFoundError,
        );
      });

      it('When there are no promotion codes with the given name, then an error indicating so is thrown', async () => {
        const mockedPromoCode = getPromoCode();
        jest.spyOn(stripe.promotionCodes, 'list').mockResolvedValue({
          data: [],
          has_more: false,
          url: '',
          lastResponse: {} as any,
          object: 'list',
        });

        await expect(paymentService.getPromoCode({ promoCodeName: mockedPromoCode.code })).rejects.toThrow(
          NotFoundError,
        );
      });
    });

    describe('Get promotion code object by name', () => {
      test('When the promotion code exists, then the discount and the products of its coupon are taken into account', async () => {
        const mockedPrice = getPrice();
        const mockedPromoCode = getPromoCode();
        const coupon = {
          ...(mockedPromoCode.promotion.coupon as Stripe.Coupon),
          applies_to: { products: ['other_product'] },
        };
        jest.spyOn(stripe.promotionCodes, 'list').mockImplementation((async (
          params: Stripe.PromotionCodeListParams,
        ) => {
          const isCouponExpanded = params.expand?.includes('data.promotion.coupon.applies_to');
          return {
            data: [
              { ...mockedPromoCode, promotion: { type: 'coupon', coupon: isCouponExpanded ? coupon : coupon.id } },
            ],
          };
        }) as any);

        await expect(
          paymentService.getPromoCodeByName(mockedPrice.product as string, mockedPromoCode.code, 'eur'),
        ).rejects.toThrow(BadRequestError);
        await expect(
          paymentService.getPromoCodeByName('other_product', mockedPromoCode.code, 'eur'),
        ).resolves.toStrictEqual({
          promoCodeName: mockedPromoCode.code,
          codeId: mockedPromoCode.id,
          amountOff: coupon.amount_off,
          percentOff: coupon.percent_off,
        });
      });

      it('When the promotion code is active and the product can be applied, then it returns the correct promo code', async () => {
        const mockedPrice = getPrice();
        const mockedPromoCode = getPromoCode();
        (mockedPromoCode.promotion.coupon as Stripe.Coupon).applies_to = { products: [mockedPrice.product as string] };
        jest.spyOn(paymentService, 'getPromoCode').mockResolvedValue(mockedPromoCode);

        const promoCodeByName = await paymentService.getPromoCodeByName(
          mockedPrice.product as string,
          mockedPromoCode.code,
          'eur',
        );

        expect(promoCodeByName).toStrictEqual({
          promoCodeName: mockedPromoCode.code,
          codeId: mockedPromoCode.id,
          amountOff: (mockedPromoCode.promotion.coupon as Stripe.Coupon).amount_off,
          percentOff: (mockedPromoCode.promotion.coupon as Stripe.Coupon).percent_off,
        });
      });

      it('When the promotion code is active and there are no products to apply, then it returns the correct promo code', async () => {
        const mockedPrice = getPrice();
        const mockedPromoCode = getPromoCode();
        jest.spyOn(paymentService, 'getPromoCode').mockResolvedValue(mockedPromoCode);

        const promoCodeByName = await paymentService.getPromoCodeByName(
          mockedPrice.product as string,
          mockedPromoCode.code,
          'eur',
        );

        expect(promoCodeByName).toStrictEqual({
          promoCodeName: mockedPromoCode.code,
          codeId: mockedPromoCode.id,
          amountOff: (mockedPromoCode.promotion.coupon as Stripe.Coupon).amount_off,
          percentOff: (mockedPromoCode.promotion.coupon as Stripe.Coupon).percent_off,
        });
      });

      it('When the promotion code is active but the product cannot be applied, then an error indicating so is thrown', async () => {
        const mockedPrice = getPrice();
        const mockedPromoCode = getPromoCode();
        jest.spyOn(paymentService, 'getPromoCode').mockResolvedValue(mockedPromoCode);

        (mockedPromoCode.promotion.coupon as Stripe.Coupon).applies_to = { products: ['other_product'] };

        await expect(
          paymentService.getPromoCodeByName(mockedPrice.product as string, mockedPromoCode.code, 'eur'),
        ).rejects.toThrow(BadRequestError);
      });
    });
  });

  describe('Create payment intent', () => {
    it('When a new payment intent is requested, then the payment intent is returned', async () => {
      const mockedUser = getUser();
      const mockedPaymentIntent = getPaymentIntent();
      const paymentIntentSpy = jest
        .spyOn(stripe.paymentIntents, 'create')
        .mockResolvedValue(mockedPaymentIntent as unknown as Stripe.Response<Stripe.PaymentIntent>);

      const paymentIntent = await paymentService.paymentIntent(mockedUser.customerId, 'eur', 100);

      expect(paymentIntent).toStrictEqual(mockedPaymentIntent);
      expect(paymentIntentSpy).toHaveBeenCalledWith({
        customer: mockedUser.customerId,
        currency: 'eur',
        amount: 100,
      });
    });

    it('When a new payment intent is requested with additional parameters, then the additional params are applied and payment intent is returned', async () => {
      const metadata = {
        type: 'test',
      };
      const mockedUser = getUser();
      const mockedPaymentIntent = getPaymentIntent({
        metadata,
      });
      const paymentIntentSpy = jest
        .spyOn(stripe.paymentIntents, 'create')
        .mockResolvedValue(mockedPaymentIntent as unknown as Stripe.Response<Stripe.PaymentIntent>);

      const paymentIntent = await paymentService.paymentIntent(mockedUser.customerId, 'eur', 100, {
        metadata,
      });

      expect(paymentIntent).toStrictEqual(mockedPaymentIntent);
      expect(paymentIntentSpy).toHaveBeenCalledWith({
        customer: mockedUser.customerId,
        currency: 'eur',
        amount: 100,
        metadata,
      });
    });
  });

  describe('Retrieve an specific charge', () => {
    it('When a charge is requested, then the correct charge object is returned', async () => {
      const mockedCharge = getCharge();

      jest.spyOn(stripe.charges, 'retrieve').mockResolvedValue(mockedCharge as Stripe.Response<Stripe.Charge>);

      const charge = await paymentService.retrieveCustomerChargeByChargeId(mockedCharge.id);

      expect(charge).toStrictEqual(mockedCharge);
    });
  });

  describe('Subscribe', () => {
    const customerId = 'cus_test_123';
    const recurringPriceId = 'price_recurring_123';
    const oneTimePriceId = 'price_onetime_123';

    test('When subscribing with a recurring price, then it creates a subscription and returns the correct data', async () => {
      const maxSpaceBytes = '107374182400';
      const mockedPrice = getPrice({
        id: recurringPriceId,
        type: 'recurring',
        metadata: {
          maxSpaceBytes,
        },
      });
      const mockedSubscription = getCreatedSubscription({
        customer: customerId,
        items: {
          data: [
            {
              price: mockedPrice,
            },
          ],
        } as any,
      });

      jest.spyOn(stripe.prices, 'retrieve').mockResolvedValue(mockedPrice as Stripe.Response<Stripe.Price>);
      const subscriptionCreateSpy = jest
        .spyOn(stripe.subscriptions, 'create')
        .mockResolvedValue(mockedSubscription as Stripe.Response<Stripe.Subscription>);

      const result = await paymentService.subscribe(customerId, recurringPriceId);

      expect(stripe.prices.retrieve).toHaveBeenCalledWith(recurringPriceId);
      expect(subscriptionCreateSpy).toHaveBeenCalledWith({
        customer: customerId,
        billing_mode: { type: 'classic' },
        items: [
          {
            price: recurringPriceId,
          },
        ],
      });
      expect(result).toEqual({
        maxSpaceBytes: parseInt(maxSpaceBytes),
        recurring: true,
      });
    });

    test('When subscribing with a one-time price, then it creates an invoice, adds invoice items, pays out of band and returns the correct data', async () => {
      const maxSpaceBytes = '107374182400';
      const mockedPrice = getPrice({
        id: oneTimePriceId,
        type: 'one_time',
        metadata: {
          maxSpaceBytes,
        },
      });
      const mockedInvoice = getInvoice({
        id: 'inv_test_123',
        customer: customerId,
      });

      jest.spyOn(stripe.prices, 'retrieve').mockResolvedValue(mockedPrice as Stripe.Response<Stripe.Price>);
      const invoiceCreateSpy = jest
        .spyOn(stripe.invoices, 'create')
        .mockResolvedValue(mockedInvoice as Stripe.Response<Stripe.Invoice>);
      const invoiceItemCreateSpy = jest
        .spyOn(stripe.invoiceItems, 'create')
        .mockResolvedValue({} as Stripe.Response<Stripe.InvoiceItem>);
      const invoicePaySpy = jest
        .spyOn(stripe.invoices, 'pay')
        .mockResolvedValue(mockedInvoice as Stripe.Response<Stripe.Invoice>);

      const result = await paymentService.subscribe(customerId, oneTimePriceId);

      expect(stripe.prices.retrieve).toHaveBeenCalledWith(oneTimePriceId);
      expect(invoiceCreateSpy).toHaveBeenCalledWith({
        customer: customerId,
        auto_advance: false,
        pending_invoice_items_behavior: 'include',
        metadata: {
          'affiliate-code': null,
          'affiliate-provider': null,
        },
      });
      expect(invoiceItemCreateSpy).toHaveBeenCalledWith({
        customer: customerId,
        pricing: { price: oneTimePriceId },
        quantity: 0,
        description: 'One-time charge',
        invoice: mockedInvoice.id,
      });
      expect(invoicePaySpy).toHaveBeenCalledWith(mockedInvoice.id, {
        paid_out_of_band: true,
      });
      expect(result).toEqual({
        maxSpaceBytes: parseInt(maxSpaceBytes),
        recurring: false,
      });
    });

    test('When subscribing with a one-time price and license code, then it includes license code information in the invoice metadata', async () => {
      const maxSpaceBytes = '107374182400';
      const licenseCode = {
        code: 'AFFILIATE123',
        provider: 'PartnerCompany',
      };
      const mockedPrice = getPrice({
        id: oneTimePriceId,
        type: 'one_time',
        metadata: {
          maxSpaceBytes,
        },
      });
      const mockedInvoice = getInvoice({
        id: 'inv_test_456',
        customer: customerId,
      });

      jest.spyOn(stripe.prices, 'retrieve').mockResolvedValue(mockedPrice as Stripe.Response<Stripe.Price>);
      const invoiceCreateSpy = jest
        .spyOn(stripe.invoices, 'create')
        .mockResolvedValue(mockedInvoice as Stripe.Response<Stripe.Invoice>);
      const invoiceItemCreateSpy = jest
        .spyOn(stripe.invoiceItems, 'create')
        .mockResolvedValue({} as Stripe.Response<Stripe.InvoiceItem>);
      jest.spyOn(stripe.invoices, 'pay').mockResolvedValue(mockedInvoice as Stripe.Response<Stripe.Invoice>);

      const result = await paymentService.subscribe(customerId, oneTimePriceId, licenseCode);

      expect(invoiceCreateSpy).toHaveBeenCalledWith({
        customer: customerId,
        auto_advance: false,
        pending_invoice_items_behavior: 'include',
        metadata: {
          'affiliate-code': licenseCode.code,
          'affiliate-provider': licenseCode.provider,
        },
      });
      expect(invoiceItemCreateSpy).toHaveBeenCalledWith({
        customer: customerId,
        pricing: { price: oneTimePriceId },
        quantity: 0,
        description: expect.stringContaining(licenseCode.provider),
        invoice: mockedInvoice.id,
      });
      expect(result).toEqual({
        maxSpaceBytes: parseInt(maxSpaceBytes),
        recurring: false,
      });
    });
  });

  describe('Annual commitment cancellation info', () => {
    beforeAll(() => {
      jest.useFakeTimers();
    });

    afterAll(() => {
      jest.useRealTimers();
    });

    test('when the user just subscribed this month, then they have 12 remaining payments and cancel date is one year from now', () => {
      jest.setSystemTime(dayjs('2026-05-05T10:00:00Z').toDate());

      const subscriptionEntity = getSubscriptionEntity({
        startDate: dayjs('2026-05-01T00:00:00Z').unix(),
      });
      const { remainingMonths, cancelAt } = paymentService.getAnnualCommitmentCancellationInfo(subscriptionEntity);

      expect(remainingMonths).toBe(12);
      expect(dayjs.unix(cancelAt).year()).toBe(2027);
      expect(dayjs.unix(cancelAt).month()).toBe(4);
    });

    test('when the user has been subscribed for 7 months, then they have 5 remaining payments', () => {
      jest.setSystemTime(dayjs('2026-05-05T10:00:00Z').toDate());

      const subscriptionEntity = getSubscriptionEntity({
        startDate: dayjs('2025-10-01T00:00:00Z').unix(),
      });
      const { remainingMonths } = paymentService.getAnnualCommitmentCancellationInfo(subscriptionEntity);

      expect(remainingMonths).toBe(5);
    });

    test('when the user completes exactly 12 months and starts a new period, then they have 12 remaining payments again', () => {
      jest.setSystemTime(dayjs('2026-10-01T10:00:00Z').toDate());

      const subscription = getSubscriptionEntity({ startDate: dayjs('2025-10-01T00:00:00Z').unix() });
      const { remainingMonths, cancelAt } = paymentService.getAnnualCommitmentCancellationInfo(subscription);

      expect(remainingMonths).toBe(12);
      expect(dayjs.unix(cancelAt).year()).toBe(2027);
    });

    test('when the user has been subscribed for 14 months, then they have 10 remaining payments and cancel date is in the second year', () => {
      jest.setSystemTime(dayjs('2026-12-01T10:00:00Z').toDate());

      const subscription = getSubscriptionEntity({ startDate: dayjs('2025-10-01T00:00:00Z').unix() });
      const { remainingMonths, cancelAt } = paymentService.getAnnualCommitmentCancellationInfo(subscription);

      expect(remainingMonths).toBe(10);
      expect(dayjs.unix(cancelAt).year()).toBe(2027);
    });

    test('when the user has 1 month left in the period, then they have 1 remaining payment', () => {
      jest.setSystemTime(dayjs('2026-09-01T10:00:00Z').toDate());

      const subscription = getSubscriptionEntity({ startDate: dayjs('2025-10-01T00:00:00Z').unix() });
      const { remainingMonths } = paymentService.getAnnualCommitmentCancellationInfo(subscription);

      expect(remainingMonths).toBe(1);
    });

    test('when the user subscribed less than 30 days ago, then they are still in their first month', () => {
      jest.setSystemTime(dayjs('2026-05-05T10:00:00Z').toDate());

      const subscription = getSubscriptionEntity({ startDate: dayjs('2026-04-28T10:00:00Z').unix() });
      const { isElegibleForCancellation } = paymentService.getAnnualCommitmentCancellationInfo(subscription);

      expect(isElegibleForCancellation).toBe(true);
    });

    test('when the user subscribed more than 30 days ago, then they are no longer in their first month', () => {
      jest.setSystemTime(dayjs('2026-05-05T10:00:00Z').toDate());

      const subscription = getSubscriptionEntity({ startDate: dayjs('2026-03-01T10:00:00Z').unix() });
      const { isElegibleForCancellation } = paymentService.getAnnualCommitmentCancellationInfo(subscription);

      expect(isElegibleForCancellation).toBe(false);
    });

    test('when the user has completed a full year and starts a new cycle, then they are not considered in their first month', () => {
      jest.setSystemTime(dayjs('2026-10-01T10:00:00Z').toDate());

      const subscription = getSubscriptionEntity({ startDate: dayjs('2025-10-01T00:00:00Z').unix() });
      const { isElegibleForCancellation } = paymentService.getAnnualCommitmentCancellationInfo(subscription);

      expect(isElegibleForCancellation).toBe(false);
    });
  });

  describe('Cancelling a subscription', () => {
    test('when the subscription has an annual commitment, then it schedules the cancellation at the end of the commitment period instead of cancelling immediately', async () => {
      jest.useFakeTimers();
      jest.setSystemTime(dayjs('2026-05-05T10:00:00Z').toDate());

      const subscription = getSubscriptionEntity({ startDate: dayjs('2025-10-01T00:00:00Z').unix() });
      const price = getPriceEntity({ commitmentPlan: true });

      jest.spyOn(stripeAdapter, 'getSubscription').mockResolvedValue(subscription);
      jest.spyOn(stripeProvider.prices, 'getById').mockResolvedValue(price);
      const updateSpy = jest.spyOn(stripe.subscriptions, 'update').mockResolvedValue(subscription as unknown as any);
      const cancelSpy = jest.spyOn(stripe.subscriptions, 'cancel').mockResolvedValue(undefined as any);

      await paymentService.cancelSubscription(subscription.id);

      const expectedCancelAt = dayjs.unix(subscription.startDate).add(1, 'year').unix();
      expect(updateSpy).toHaveBeenCalledWith(subscription.id, { cancel_at: expectedCancelAt });
      expect(cancelSpy).not.toHaveBeenCalled();

      jest.useRealTimers();
    });

    test('when the subscription has annual commitment but the user just subscribed this month, then it cancels immediately without waiting for the year to end', async () => {
      jest.useFakeTimers();
      jest.setSystemTime(dayjs('2026-05-05T10:00:00Z').toDate());

      const subscription = getSubscriptionEntity({ startDate: dayjs('2026-04-28T00:00:00Z').unix() });
      const price = getPriceEntity({ commitmentPlan: true });

      jest.spyOn(stripeAdapter, 'getSubscription').mockResolvedValue(subscription);
      jest.spyOn(stripeProvider.prices, 'getById').mockResolvedValue(price);
      const deleteSpy = jest.spyOn(stripeAdapter, 'cancelSubscription').mockResolvedValue();
      const updateSpy = jest.spyOn(stripe.subscriptions, 'update').mockResolvedValue(undefined as any);

      await paymentService.cancelSubscription(subscription.id);

      expect(deleteSpy).toHaveBeenCalledWith(subscription.id);
      expect(updateSpy).not.toHaveBeenCalled();

      jest.useRealTimers();
    });

    test('when the subscription has no annual commitment, then it cancels immediately', async () => {
      const subscription = getSubscriptionEntity();
      const price = getPriceEntity({ commitmentPlan: false });

      jest.spyOn(stripeAdapter, 'getSubscription').mockResolvedValue(subscription);
      jest.spyOn(stripeProvider.prices, 'getById').mockResolvedValue(price);
      const deleteSpy = jest.spyOn(stripeAdapter, 'cancelSubscription').mockResolvedValue();
      const updateSpy = jest.spyOn(stripe.subscriptions, 'update').mockResolvedValue(undefined as any);

      await paymentService.cancelSubscription(subscription.id);

      expect(deleteSpy).toHaveBeenCalledWith(subscription.id);
      expect(updateSpy).not.toHaveBeenCalled();
    });
  });

  describe('Reactivating a subscription', () => {
    test('when the subscription has a scheduled cancellation, then it clears the cancel_at so it keeps renewing', async () => {
      const subscription = getSubscriptionEntity({ cancelAt: dayjs().add(1, 'month').unix() });

      jest.spyOn(stripeAdapter, 'getSubscription').mockResolvedValue(subscription);
      const updateSpy = jest.spyOn(stripeAdapter, 'updateSubscription').mockResolvedValue(subscription);

      await paymentService.reactivateSubscription(subscription.id);

      expect(updateSpy).toHaveBeenCalledWith(subscription.id, { cancel_at: '' });
    });

    test('when the subscription has no scheduled cancellation, then an error is thrown and no update is made', async () => {
      const subscription = getSubscriptionEntity({ cancelAt: undefined });

      jest.spyOn(stripeAdapter, 'getSubscription').mockResolvedValue(subscription);
      const updateSpy = jest.spyOn(stripeAdapter, 'updateSubscription').mockResolvedValue(subscription);

      await expect(paymentService.reactivateSubscription(subscription.id)).rejects.toThrow(BadRequestError);
      expect(updateSpy).not.toHaveBeenCalled();
    });
  });

  describe('Active subscriptions', () => {
    const mockStripeSubscriptions = (subscriptions: Stripe.Subscription[]) =>
      jest.spyOn(stripe.subscriptions, 'list').mockResolvedValue({ data: subscriptions } as any);

    const withProductType = (subscription: Stripe.Subscription, type?: string) =>
      ({
        ...subscription,
        plan: {
          ...subscription.items.data[0].plan,
          product: getProduct({ params: { metadata: type ? { type } : {} } }),
        },
      }) as unknown as Stripe.Subscription;

    test('When the customer has subscriptions in several states, then only the active, trialing and past due ones are returned', async () => {
      const active = getCreatedSubscription({ status: 'active' });
      const trialing = getCreatedSubscription({ status: 'trialing' });
      const pastDue = getCreatedSubscription({ status: 'past_due' });
      const canceled = getCreatedSubscription({ status: 'canceled' });
      mockStripeSubscriptions([active, trialing, pastDue, canceled]);

      const subscriptions = await paymentService.getActiveSubscriptions('cus_test');

      expect(subscriptions.map((subscription) => subscription.id)).toStrictEqual([active.id, trialing.id, pastDue.id]);
    });

    const mockBusinessProducts = (businessSubscriptions: Stripe.Subscription[]) =>
      jest.spyOn(paymentService['productsRepository'], 'findByType').mockResolvedValue(
        businessSubscriptions.map((subscription) => ({
          paymentGatewayId: subscription.items.data[0].price.product,
        })) as any,
      );

    test('When the customer has an individual and a business subscription, then each type gets its own subscription', async () => {
      const individual = withProductType(getCreatedSubscription({ status: 'active' }));
      const business = withProductType(getCreatedSubscription({ status: 'active' }), UserType.Business);
      mockStripeSubscriptions([business, individual]);
      mockBusinessProducts([business]);

      const individualEntity = await paymentService.getActiveSubscriptionEntity('cus_test', UserType.Individual);
      const businessEntity = await paymentService.getActiveSubscriptionEntity('cus_test', UserType.Business);

      expect(individualEntity.id).toBe(individual.id);
      expect(businessEntity.id).toBe(business.id);
    });

    test('When the customer has an active subscription, then its period ends when the billing period of its item ends', async () => {
      const subscription = withProductType(getCreatedSubscription({ status: 'active' }));
      mockStripeSubscriptions([subscription]);

      const entity = await paymentService.getActiveSubscriptionEntity('cus_test', UserType.Individual);

      expect(entity.currentPeriodEnd).toBe(subscription.items.data[0].current_period_end);
    });

    test('When the customer has no active subscription of the requested type, then an error indicating so is thrown', async () => {
      mockStripeSubscriptions([withProductType(getCreatedSubscription({ status: 'active' }))]);
      mockBusinessProducts([]);

      await expect(paymentService.getActiveSubscriptionEntity('cus_test', UserType.Business)).rejects.toThrow(
        NotFoundSubscriptionError,
      );
    });
  });

  describe('Changing the subscription plan', () => {
    const subscriptionWith = ({
      annualCommitment,
      startedDaysAgo,
    }: {
      annualCommitment: boolean;
      startedDaysAgo: number;
    }): Stripe.Subscription => {
      const subscription = getCreatedSubscription({
        status: 'active',
        start_date: dayjs().subtract(startedDaysAgo, 'day').unix(),
      });
      const [item] = subscription.items.data;
      return {
        ...subscription,
        items: {
          ...subscription.items,
          data: [
            {
              ...item,
              price: { ...item.price, metadata: annualCommitment ? { annualCommitment: 'true' } : {} },
            },
          ],
        },
      };
    };

    const mockPlanChange = ({
      currentSubscription = subscriptionWith({ annualCommitment: false, startedDaysAgo: 90 }),
      pendingPayment,
    }: {
      currentSubscription?: Stripe.Subscription;
      pendingPayment?: Partial<Stripe.PaymentIntent>;
    } = {}) => {
      jest.spyOn(paymentService, 'getActiveSubscriptions').mockResolvedValue([currentSubscription as any]);
      jest
        .spyOn(stripe.prices, 'retrieve')
        .mockResolvedValue(getPrice({ product: getProduct({ params: { metadata: {} } }) }) as any);
      jest.spyOn(stripe.invoices, 'retrieve').mockResolvedValue({
        id: 'in_plan_change',
        status: pendingPayment ? 'open' : 'paid',
        payments: {
          data: pendingPayment ? [{ payment: { type: 'payment_intent', payment_intent: pendingPayment } }] : [],
        },
      } as any);
      return jest
        .spyOn(stripe.subscriptions, 'update')
        .mockResolvedValue({ ...currentSubscription, latest_invoice: 'in_plan_change' } as any);
    };

    test('When the plan is changed, then the new plan only takes effect once its payment is completed', async () => {
      const updateSpy = mockPlanChange();

      await paymentService.updateSubscriptionPrice({ customerId: 'cus_test', priceId: 'price_new' });

      expect(updateSpy).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({
          payment_behavior: 'pending_if_incomplete',
          proration_behavior: 'none',
          billing_cycle_anchor: { type: 'now' },
        }),
      );
    });

    test('When the plan is changed, then the current discounts of the subscription are kept', async () => {
      const updateSpy = mockPlanChange();

      await paymentService.updateSubscriptionPrice({ customerId: 'cus_test', priceId: 'price_new' });

      expect(updateSpy.mock.calls[0][1]).not.toHaveProperty('discounts');
    });

    test('When the bank asks the user to confirm the payment of the new plan, then the secret to confirm it is returned', async () => {
      mockPlanChange({
        pendingPayment: { status: 'requires_action', client_secret: 'pi_secret' },
      });

      const result = await paymentService.updateSubscriptionPrice({ customerId: 'cus_test', priceId: 'price_new' });

      expect(result).toStrictEqual({ is3DSecureRequired: true, clientSecret: 'pi_secret' });
    });

    test('When the new plan is paid at once, then the user is not asked to confirm the payment', async () => {
      mockPlanChange();

      const result = await paymentService.updateSubscriptionPrice({ customerId: 'cus_test', priceId: 'price_new' });

      expect(result).toStrictEqual({ is3DSecureRequired: false, clientSecret: '' });
    });

    test('When the card of the user is declined, then the user is told why the plan was not changed', async () => {
      mockPlanChange({
        pendingPayment: {
          status: 'requires_payment_method',
          client_secret: 'pi_secret',
          last_payment_error: { message: 'Your card was declined.', type: 'card_error' },
        },
      });

      await expect(
        paymentService.updateSubscriptionPrice({ customerId: 'cus_test', priceId: 'price_new' }),
      ).rejects.toThrow(new PlanChangePaymentDeclinedError('Your card was declined.'));
    });

    test('When the user is in the middle of an annual commitment, then the plan is not changed', async () => {
      const updateSpy = mockPlanChange({
        currentSubscription: subscriptionWith({ annualCommitment: true, startedDaysAgo: 90 }),
      });

      await expect(
        paymentService.updateSubscriptionPrice({ customerId: 'cus_test', priceId: 'price_new' }),
      ).rejects.toThrow(CommitmentPlanChangeError);
      expect(updateSpy).not.toHaveBeenCalled();
    });

    test('When the user is in the first month of an annual commitment, then the plan can be changed', async () => {
      const updateSpy = mockPlanChange({
        currentSubscription: subscriptionWith({ annualCommitment: true, startedDaysAgo: 10 }),
      });

      await paymentService.updateSubscriptionPrice({ customerId: 'cus_test', priceId: 'price_new' });

      expect(updateSpy).toHaveBeenCalled();
    });
  });

  describe('Getting the user subscription', () => {
    const makeActiveSubscription = (priceMetadata: Record<string, string> = {}, overrides = {}) => {
      const base = getCreatedSubscription();
      const price = getPrice({ metadata: { maxSpaceBytes: '107374182400', ...priceMetadata } });
      const product = getProduct({});
      return {
        ...base,
        plan: {
          ...base.items.data[0].plan,
          product,
          amount: 999,
          currency: 'eur',
          interval: 'month',
          interval_count: 1,
          nickname: 'monthly',
        },
        items: { ...base.items, data: [{ ...base.items.data[0], price, current_period_end: 1800000000 }] },
        ...overrides,
      } as any;
    };

    const mockUpcomingInvoice = (
      totals: { total: number; total_excluding_tax: number | null } = { total: 999, total_excluding_tax: 999 },
    ) => {
      jest.spyOn(stripe.invoices, 'createPreview').mockResolvedValue(totals as any);
    };

    test('when the user has no active subscription, then it returns a free plan', async () => {
      jest.spyOn(paymentService, 'getActiveSubscriptions').mockResolvedValue([]);

      const result = await paymentService.getUserSubscription('cus_test', UserType.Individual);

      expect(result).toEqual({ type: 'free' });
    });

    test('when the user has an active individual subscription without annual commitment, then it returns the subscription details', async () => {
      const subscription = makeActiveSubscription();
      jest.spyOn(paymentService, 'getActiveSubscriptions').mockResolvedValue([subscription]);
      mockUpcomingInvoice();

      const result = await paymentService.getUserSubscription('cus_test', UserType.Individual);

      expect(result.type).toBe('subscription');
      if (result.type === 'subscription') {
        expect(result.plan.commitment.enabled).toBe(false);
        expect(result.plan.commitment.remainingMonths).toBeUndefined();
      }
    });

    test('when the user has an active subscription with annual commitment, then it includes the remaining months and cancellation date', async () => {
      jest.useFakeTimers();
      jest.setSystemTime(dayjs('2026-05-05T10:00:00Z').toDate());

      const subscription = makeActiveSubscription(
        { annualCommitment: 'true' },
        { start_date: dayjs('2025-10-01T00:00:00Z').unix() },
      );
      jest.spyOn(paymentService, 'getActiveSubscriptions').mockResolvedValue([subscription]);
      jest.spyOn(stripeProvider.prices, 'getById').mockResolvedValue(getPriceEntity());
      mockUpcomingInvoice();

      const result = await paymentService.getUserSubscription('cus_test', UserType.Individual);

      const expectedCancellationDate = dayjs('2025-10-01T00:00:00Z').add(1, 'year').toISOString();

      if (result.type === 'subscription') {
        expect(result.plan.commitment.enabled).toBe(true);
        expect(result.plan.commitment.remainingMonths).toBe(5);
        expect(result.plan.commitment.cancellationDate).toBe(expectedCancellationDate);
      }

      jest.useRealTimers();
    });

    test('when the user has an active subscription, then the next payment is due when the current billing period ends', async () => {
      jest.spyOn(paymentService, 'getActiveSubscriptions').mockResolvedValue([makeActiveSubscription()]);
      mockUpcomingInvoice();

      const result = await paymentService.getUserSubscription('cus_test', UserType.Individual);

      expect(result.type === 'subscription' && result.nextPayment).toBe(1800000000);
    });

    test('when the next invoice includes taxes, then the subscription shows taxes as enabled', async () => {
      jest.spyOn(paymentService, 'getActiveSubscriptions').mockResolvedValue([makeActiveSubscription()]);
      mockUpcomingInvoice({ total: 1210, total_excluding_tax: 1000 });

      const result = await paymentService.getUserSubscription('cus_test', UserType.Individual);

      expect(result.type === 'subscription' && result.plan.tax?.enabled).toBe(true);
    });

    test('when the next invoice has no taxes, then the subscription shows taxes as disabled', async () => {
      jest.spyOn(paymentService, 'getActiveSubscriptions').mockResolvedValue([makeActiveSubscription()]);
      mockUpcomingInvoice({ total: 1000, total_excluding_tax: 1000 });

      const result = await paymentService.getUserSubscription('cus_test', UserType.Individual);

      expect(result.type === 'subscription' && result.plan.tax?.enabled).toBe(false);
    });

    test('when the user has an active subscription, then the amount of the next payment is the one of that subscription', async () => {
      const subscription = makeActiveSubscription();
      jest.spyOn(paymentService, 'getActiveSubscriptions').mockResolvedValue([subscription]);
      jest.spyOn(stripe.invoices, 'createPreview').mockImplementation((async (params: any) => {
        if (!params?.subscription) {
          throw new Stripe.errors.StripeInvalidRequestError({
            type: 'invalid_request_error',
            message: 'You must provide at least one of: `subscription`, `schedule`, `subscription_details.items`.',
          });
        }
        return { total: params.subscription === subscription.id ? 1210 : 0, total_excluding_tax: 1000 };
      }) as any);

      const result = await paymentService.getUserSubscription('cus_test', UserType.Individual);

      expect(result.type === 'subscription' && result.amountAfterCoupon).toBe(1210);
    });

    describe('Billing period of the subscription', () => {
      const makeSubscriptionBilledEvery = (
        interval: 'month' | 'year',
        intervalCount: number,
        priceMetadata: Record<string, string> = {},
      ) => {
        const subscription = makeActiveSubscription(priceMetadata);
        const [item] = subscription.items.data;
        return {
          ...subscription,
          plan: {
            ...subscription.plan,
            interval,
            interval_count: intervalCount,
            nickname: null,
          },
          items: {
            ...subscription.items,
            data: [
              {
                ...item,
                price: {
                  ...item.price,
                  recurring: { ...item.price.recurring, interval, interval_count: intervalCount },
                },
              },
            ],
          },
        };
      };

      const getBillingPeriod = async (subscription: ReturnType<typeof makeSubscriptionBilledEvery>) => {
        jest.spyOn(paymentService, 'getActiveSubscriptions').mockResolvedValue([subscription]);
        mockUpcomingInvoice();

        const result = await paymentService.getUserSubscription('cus_test', UserType.Individual);
        if (result.type !== 'subscription') throw new Error('Expected a subscription');

        return {
          renewalPeriod: result.plan.renewalPeriod,
          interval: result.interval,
          intervalCount: result.intervalCount,
        };
      };

      test('When the subscription is billed every month, then it renews monthly', async () => {
        await expect(getBillingPeriod(makeSubscriptionBilledEvery('month', 1))).resolves.toStrictEqual({
          renewalPeriod: RenewalPeriod.Monthly,
          interval: 'month',
          intervalCount: 1,
        });
      });

      test('When the subscription is billed every year, then it renews annually', async () => {
        await expect(getBillingPeriod(makeSubscriptionBilledEvery('year', 1))).resolves.toStrictEqual({
          renewalPeriod: RenewalPeriod.Annually,
          interval: 'year',
          intervalCount: 1,
        });
      });

      test('When the subscription is billed every 2 years, then it renews every two years', async () => {
        await expect(getBillingPeriod(makeSubscriptionBilledEvery('year', 2))).resolves.toStrictEqual({
          renewalPeriod: RenewalPeriod.Biennially,
          interval: 'year',
          intervalCount: 2,
        });
      });

      test('When the subscription is billed every 3 years, then it renews every three years', async () => {
        await expect(getBillingPeriod(makeSubscriptionBilledEvery('year', 3))).resolves.toStrictEqual({
          renewalPeriod: RenewalPeriod.Triennially,
          interval: 'year',
          intervalCount: 3,
        });
      });

      test('When the subscription is paid monthly with an annual commitment, then it is still reported as a yearly plan', async () => {
        jest.spyOn(stripeProvider.prices, 'getById').mockResolvedValue(getPriceEntity());

        await expect(
          getBillingPeriod(makeSubscriptionBilledEvery('month', 1, { annualCommitment: 'true' })),
        ).resolves.toStrictEqual({
          renewalPeriod: RenewalPeriod.Annually,
          interval: 'year',
          intervalCount: 1,
        });
      });
    });

    test('when the user has a business subscription, then it returns the subscription with business type', async () => {
      const subscription = makeActiveSubscription({}, { product: { metadata: { type: 'business' } } });
      jest.spyOn(paymentService, 'getActiveSubscriptions').mockResolvedValue([subscription]);
      mockUpcomingInvoice();

      jest
        .spyOn(paymentService['productsRepository'], 'findByType')
        .mockResolvedValue([{ paymentGatewayId: subscription.items.data[0].price.product } as any]);

      const result = await paymentService.getUserSubscription('cus_test', UserType.Business);

      expect(result.type).toBe('subscription');
    });
  });

  describe('Charge remaining subscription amount', () => {
    const customerEntity = getCustomerEntity();
    const priceEntity = getPriceEntity();
    test('When the user subscription ends this month(last month of commitment), then an error indicating so is thrown', async () => {
      const subscription = getSubscriptionEntity({ startDate: dayjs().subtract(11, 'month').unix() });
      jest.spyOn(stripeAdapter, 'getCustomer').mockResolvedValue(customerEntity);
      jest.spyOn(stripeProvider.prices, 'getById').mockResolvedValue(priceEntity);

      await expect(paymentService.createEarlyCancellationCharge(subscription)).rejects.toThrow(
        SubscriptionNotEligibleForEarlyChargeError,
      );
    });

    test('When the user does not have a default payment method, then an error indicating so is thrown', async () => {
      const subscription = getSubscriptionEntity({ paymentMethod: undefined });
      jest.spyOn(stripeAdapter, 'getCustomer').mockResolvedValue(customerEntity);
      jest.spyOn(stripeProvider.prices, 'getById').mockResolvedValue(priceEntity);

      await expect(paymentService.createEarlyCancellationCharge(subscription)).rejects.toThrow(
        PaymentMethodNotFoundError,
      );
    });

    test('When there is no client secret id when finalizing the invoice, then an error indicating so is thrown', async () => {
      const subscription = getSubscriptionEntity({ paymentMethod: 'pm_test_default' });
      const invoiceEntity = getInvoiceEntity({
        clientSecretId: undefined,
      });
      jest.spyOn(stripeAdapter, 'getCustomer').mockResolvedValue(customerEntity);
      jest.spyOn(stripeProvider.prices, 'getById').mockResolvedValue(priceEntity);
      jest.spyOn(stripeAdapter, 'createInvoice').mockResolvedValue(invoiceEntity);
      jest.spyOn(stripeAdapter, 'addInvoiceItems').mockResolvedValue(invoiceEntity);
      jest.spyOn(stripeAdapter, 'finalizeInvoice').mockResolvedValue(invoiceEntity);

      await expect(paymentService.createEarlyCancellationCharge(subscription)).rejects.toThrow(
        ClientSecretNotFoundError,
      );
    });

    test('When the user has a subscription, then the remaining subscription amount is charged', async () => {
      const subscription = getSubscriptionEntity({ paymentMethod: 'pm_test_default' });
      const invoiceEntity = getInvoiceEntity({
        clientSecretId: 'pi_test_secret',
      });
      const invoiceItemsEntity = getInvoiceItemsEntity();
      const expectedClientSecret = 'pi_test_secret';
      jest.spyOn(stripeAdapter, 'getCustomer').mockResolvedValue(customerEntity);
      jest.spyOn(stripeProvider.prices, 'getById').mockResolvedValue(priceEntity);
      jest.spyOn(stripeAdapter, 'createInvoice').mockResolvedValue(invoiceEntity);
      const addInvoiceItemsSpy = jest.spyOn(stripeAdapter, 'addInvoiceItems').mockResolvedValue(invoiceItemsEntity);
      jest.spyOn(stripeAdapter, 'finalizeInvoice').mockResolvedValue(invoiceEntity);

      const result = await paymentService.createEarlyCancellationCharge(subscription);

      expect(result).toStrictEqual({ clientSecret: expectedClientSecret });
      expect(addInvoiceItemsSpy).toHaveBeenCalledWith(
        invoiceEntity.id,
        subscription.customer,
        expect.objectContaining({
          description: expect.any(String),
          amount: expect.any(Number),
          metadata: { price_id: subscription.priceId },
        }),
      );
    });

    test('When the remaining amount is charged, then the secret to pay the final invoice in Stripe is returned', async () => {
      const subscription = getSubscriptionEntity({ paymentMethod: 'pm_test_default' });
      jest.spyOn(stripeAdapter, 'getCustomer').mockResolvedValue(customerEntity);
      jest.spyOn(stripeProvider.prices, 'getById').mockResolvedValue(priceEntity);
      jest.spyOn(stripeAdapter, 'shouldCalculateTaxForCustomer').mockResolvedValue(false);
      jest.spyOn(stripe.invoices, 'create').mockResolvedValue({ id: 'in_early', status: 'draft' } as any);
      jest.spyOn(stripe.invoiceItems, 'create').mockResolvedValue({ id: 'ii_early' } as any);
      jest.spyOn(stripe.invoices, 'finalizeInvoice').mockResolvedValue({
        id: 'in_early',
        status: 'open',
        confirmation_secret: { client_secret: 'pi_early_secret', type: 'payment_intent' },
      } as any);

      const result = await paymentService.createEarlyCancellationCharge(subscription);

      expect(result).toStrictEqual({ clientSecret: 'pi_early_secret' });
    });
  });

  describe('Prices with the plan they grant', () => {
    test('When the price belongs to a product with a tier, then it carries that tier and its plan name', async () => {
      const premiumPrice = getPriceEntity({ productId: 'prod_premium', interval: 'year', planName: 'premium' });
      const premiumTier = newTier({ id: 'tier_premium', productId: 'prod_premium', billingType: 'subscription' });
      jest.spyOn(stripeProvider.prices, 'getById').mockResolvedValue(premiumPrice);
      jest.spyOn(tiersRepository, 'findByProductId').mockResolvedValue(premiumTier);

      const price = await paymentService.getPrice(premiumPrice.id, 'eur');

      expect(price.tierId).toBe('tier_premium');
      expect(price.planName).toBe('premium');
    });

    test('When the price belongs to a product without a tier, then it has no tier and no plan name even if it is named', async () => {
      const storageOnlyPrice = getPriceEntity({ productId: 'prod_storage_2tb', interval: 'year', planName: 'premium' });
      jest.spyOn(stripeProvider.prices, 'getById').mockResolvedValue(storageOnlyPrice);
      jest.spyOn(tiersRepository, 'findByProductId').mockResolvedValue(null);

      const price = await paymentService.getPrice(storageOnlyPrice.id, 'eur');

      expect(price.tierId).toBeNull();
      expect(price.planName).toBeNull();
    });

    test('When the price has a tier but is not named after a plan, then it carries the tier and no plan name', async () => {
      const unnamedPrice = getPriceEntity({ productId: 'prod_unnamed', interval: 'year' });
      const unnamedTier = newTier({ id: 'tier_unnamed', productId: 'prod_unnamed', billingType: 'subscription' });
      jest.spyOn(stripeProvider.prices, 'getById').mockResolvedValue(unnamedPrice);
      jest.spyOn(tiersRepository, 'findByProductId').mockResolvedValue(unnamedTier);

      const price = await paymentService.getPrice(unnamedPrice.id, 'eur');

      expect(price.tierId).toBe('tier_unnamed');
      expect(price.planName).toBeNull();
    });

    test('When the price is a lifetime, then the lifetime tier of its product is looked up', async () => {
      const lifetimePrice = getPriceEntity({ productId: 'prod_ultimate', interval: 'lifetime', recurring: false });
      jest.spyOn(stripeProvider.prices, 'getById').mockResolvedValue(lifetimePrice);
      const tierLookupSpy = jest.spyOn(tiersRepository, 'findByProductId').mockResolvedValue(null);

      await paymentService.getPrice(lifetimePrice.id, 'eur');

      expect(tierLookupSpy).toHaveBeenCalledWith({ productId: 'prod_ultimate', billingType: 'lifetime' });
    });

    test('When the price is recurring, then the subscription tier of its product is looked up', async () => {
      const monthlyPrice = getPriceEntity({ productId: 'prod_essential', interval: 'month' });
      jest.spyOn(stripeProvider.prices, 'getById').mockResolvedValue(monthlyPrice);
      const tierLookupSpy = jest.spyOn(tiersRepository, 'findByProductId').mockResolvedValue(null);

      await paymentService.getPrice(monthlyPrice.id, 'eur');

      expect(tierLookupSpy).toHaveBeenCalledWith({ productId: 'prod_essential', billingType: 'subscription' });
    });

    test('When the tiers cannot be read, then getting the price fails', async () => {
      const premiumPrice = getPriceEntity({ productId: 'prod_premium', interval: 'year', planName: 'premium' });
      const databaseError = new Error('Database unavailable');
      jest.spyOn(stripeProvider.prices, 'getById').mockResolvedValue(premiumPrice);
      jest.spyOn(tiersRepository, 'findByProductId').mockRejectedValue(databaseError);

      await expect(paymentService.getPrice(premiumPrice.id, 'eur')).rejects.toThrow(databaseError);
    });

    test('When listing the prices, then each one carries the plan it grants', async () => {
      const premiumPrice = getPriceEntity({ productId: 'prod_premium', interval: 'year', planName: 'premium' });
      const storageOnlyPrice = getPriceEntity({ productId: 'prod_storage_2tb', interval: 'year', planName: 'premium' });
      const premiumTier = newTier({ id: 'tier_premium', productId: 'prod_premium', billingType: 'subscription' });
      jest.spyOn(stripeProvider.prices, 'listAvailable').mockResolvedValue([premiumPrice, storageOnlyPrice]);
      jest.spyOn(tiersRepository, 'findByProductId').mockResolvedValueOnce(premiumTier).mockResolvedValueOnce(null);

      const prices = await paymentService.getPrices('eur');

      expect(prices[0]).toMatchObject({ tierId: 'tier_premium', planName: 'premium' });
      expect(prices[1]).toMatchObject({ tierId: null, planName: null });
    });
  });

  describe('Plan of the user', () => {
    test('When a lifetime user has a lifetime tier, then the plan is that lifetime with its product and tier', async () => {
      const lifetimeUser = getUser({ lifetime: true });
      const ultimateLifetimeTier = newTier({
        id: 'tier_ultimate',
        productId: 'prod_ultimate',
        billingType: 'lifetime',
      });
      jest
        .spyOn(usersTiersRepository, 'findTierIdByUserId')
        .mockResolvedValue([{ id: 'user_tier', userId: lifetimeUser.id, tierId: 'tier_ultimate' }]);
      jest.spyOn(tiersRepository, 'findByTierId').mockResolvedValue(ultimateLifetimeTier);

      const plan = await paymentService.getUserPlan(lifetimeUser, UserType.Individual);

      expect(plan).toStrictEqual({ type: 'lifetime', productId: 'prod_ultimate', tierId: 'tier_ultimate' });
    });

    test('When a lifetime user has no tier, then the plan is a lifetime without product or tier', async () => {
      const lifetimeUser = getUser({ lifetime: true });
      jest.spyOn(usersTiersRepository, 'findTierIdByUserId').mockResolvedValue([]);

      const plan = await paymentService.getUserPlan(lifetimeUser, UserType.Individual);

      expect(plan).toStrictEqual({ type: 'lifetime', productId: undefined, tierId: null });
    });

    test('When a lifetime user only has a subscription tier, then the plan is a lifetime without product or tier', async () => {
      const lifetimeUser = getUser({ lifetime: true });
      const essentialTier = newTier({ id: 'tier_essential', productId: 'prod_essential', billingType: 'subscription' });
      jest
        .spyOn(usersTiersRepository, 'findTierIdByUserId')
        .mockResolvedValue([{ id: 'user_tier', userId: lifetimeUser.id, tierId: 'tier_essential' }]);
      jest.spyOn(tiersRepository, 'findByTierId').mockResolvedValue(essentialTier);

      const plan = await paymentService.getUserPlan(lifetimeUser, UserType.Individual);

      expect(plan).toStrictEqual({ type: 'lifetime', productId: undefined, tierId: null });
    });

    test('When a subscriber has the tier of the subscribed product, then the plan includes that tier', async () => {
      const subscriber = getUser({ lifetime: false });
      const premiumSubscription = getSubscription({ type: 'subscription', productId: 'prod_premium' });
      const premiumTier = newTier({ id: 'tier_premium', productId: 'prod_premium', billingType: 'subscription' });
      jest.spyOn(paymentService, 'getUserSubscription').mockResolvedValue(premiumSubscription);
      jest
        .spyOn(usersTiersRepository, 'findTierIdByUserId')
        .mockResolvedValue([{ id: 'user_tier', userId: subscriber.id, tierId: 'tier_premium' }]);
      jest.spyOn(tiersRepository, 'findByTierId').mockResolvedValue(premiumTier);

      const plan = await paymentService.getUserPlan(subscriber, UserType.Individual);

      expect(plan).toStrictEqual({ ...premiumSubscription, tierId: 'tier_premium' });
    });

    test('When a subscriber only has the tier of another product, then the plan has no tier', async () => {
      const subscriber = getUser({ lifetime: false });
      const storageOnlySubscription = getSubscription({ type: 'subscription', productId: 'prod_storage_2tb' });
      const premiumTier = newTier({ id: 'tier_premium', productId: 'prod_premium', billingType: 'subscription' });
      jest.spyOn(paymentService, 'getUserSubscription').mockResolvedValue(storageOnlySubscription);
      jest
        .spyOn(usersTiersRepository, 'findTierIdByUserId')
        .mockResolvedValue([{ id: 'user_tier', userId: subscriber.id, tierId: 'tier_premium' }]);
      jest.spyOn(tiersRepository, 'findByTierId').mockResolvedValue(premiumTier);

      const plan = await paymentService.getUserPlan(subscriber, UserType.Individual);

      expect(plan).toStrictEqual({ ...storageOnlySubscription, tierId: null });
    });

    test('When a subscriber has several tiers, then the plan includes the tier of the subscribed product', async () => {
      const subscriber = getUser({ lifetime: false });
      const premiumSubscription = getSubscription({ type: 'subscription', productId: 'prod_premium' });
      const otherTier = newTier({ id: 'tier_other', productId: 'prod_other', billingType: 'subscription' });
      const premiumTier = newTier({ id: 'tier_premium', productId: 'prod_premium', billingType: 'subscription' });
      jest.spyOn(paymentService, 'getUserSubscription').mockResolvedValue(premiumSubscription);
      jest.spyOn(usersTiersRepository, 'findTierIdByUserId').mockResolvedValue([
        { id: 'user_tier_other', userId: subscriber.id, tierId: 'tier_other' },
        { id: 'user_tier_premium', userId: subscriber.id, tierId: 'tier_premium' },
      ]);
      jest.spyOn(tiersRepository, 'findByTierId').mockResolvedValueOnce(otherTier).mockResolvedValueOnce(premiumTier);

      const plan = await paymentService.getUserPlan(subscriber, UserType.Individual);

      expect(plan).toStrictEqual({ ...premiumSubscription, tierId: 'tier_premium' });
    });

    test('When a subscriber has no tier, then the plan has no tier', async () => {
      const subscriber = getUser({ lifetime: false });
      const premiumSubscription = getSubscription({ type: 'subscription', productId: 'prod_premium' });
      jest.spyOn(paymentService, 'getUserSubscription').mockResolvedValue(premiumSubscription);
      jest.spyOn(usersTiersRepository, 'findTierIdByUserId').mockResolvedValue([]);

      const plan = await paymentService.getUserPlan(subscriber, UserType.Individual);

      expect(plan).toStrictEqual({ ...premiumSubscription, tierId: null });
    });

    test('When the user has no paid plan, then the plan is free', async () => {
      const freeUser = getUser({ lifetime: false });
      jest.spyOn(paymentService, 'getUserSubscription').mockResolvedValue({ type: 'free' });

      const plan = await paymentService.getUserPlan(freeUser, UserType.Individual);

      expect(plan).toStrictEqual({ type: 'free' });
    });

    test('When the plan asked for is a business one, then it is returned without a tier', async () => {
      const businessOwner = getUser({ lifetime: false });
      const businessSubscription = getSubscription({ type: 'subscription', userType: UserType.Business });
      jest.spyOn(paymentService, 'getUserSubscription').mockResolvedValue(businessSubscription);

      const plan = await paymentService.getUserPlan(businessOwner, UserType.Business);

      expect(plan).toStrictEqual(businessSubscription);
    });

    test('When the tiers of the user cannot be read, then getting the plan fails', async () => {
      const lifetimeUser = getUser({ lifetime: true });
      const databaseError = new Error('Database unavailable');
      jest.spyOn(usersTiersRepository, 'findTierIdByUserId').mockRejectedValue(databaseError);

      await expect(paymentService.getUserPlan(lifetimeUser, UserType.Individual)).rejects.toThrow(databaseError);
    });
  });
});
