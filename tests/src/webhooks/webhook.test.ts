import { FastifyInstance } from 'fastify';
import { closeServerAndDatabase, getTestDependencies, initializeServerAndDatabase } from '../utils/initializeServer';
import Stripe from 'stripe';
import { getCustomer, getInvoice, getPaymentIntent, getPaymentMethod } from '../fixtures';
import handleFundsCaptured from '../../../src/webhooks/handleFundsCaptured';
import { PaymentService } from '../../../src/services/payment.service';
import { ObjectStorageService } from '../../../src/services/objectStorage.service';
import { UsersService } from '../../../src/services/users.service';
import handleInvoicePaymentFailed from '../../../src/webhooks/handleInvoicePaymentFailed';
import { InvoiceCompletedHandler } from '../../../src/webhooks/events/invoices/InvoiceCompletedHandler';
import { StripeAdapter } from '../../../src/infrastructure/adapters/stripe.adapter';
import { Customer } from '../../../src/infrastructure/domain/entities/customer';
import { PaymentMethod } from '../../../src/infrastructure/domain/entities/paymentMethod';

let app: FastifyInstance;

jest.mock('../../../src/webhooks/handleFundsCaptured');
jest.mock('../../../src/webhooks/handleInvoicePaymentFailed');

const secret = 'whsec_lorim_ipsum_etc_etc';

beforeAll(async () => {
  process.env.STRIPE_WEBHOOK_KEY = secret;
  app = await initializeServerAndDatabase();
});

afterAll(async () => {
  await closeServerAndDatabase();
});

describe('Webhook events', () => {
  describe('The webhooks are called correctly', () => {
    test('When the event payment_intent.amount_capturable_updated is triggered, then the correct function is called', async () => {
      const mockedPaymentIntent = getPaymentIntent();
      const event = {
        id: 'evt_1',
        type: 'payment_intent.amount_capturable_updated',
        data: { object: mockedPaymentIntent },
      };
      const payloadToString = JSON.stringify(event);

      const header = Stripe.webhooks.generateTestHeaderString({
        payload: payloadToString,
        secret,
      });

      const response = await app.inject({
        method: 'POST',
        path: 'webhook',
        body: Buffer.from(payloadToString),
        headers: {
          'stripe-signature': header,
          'content-type': 'application/json',
        },
      });

      expect(response.statusCode).toBe(204);
      expect(handleFundsCaptured).toHaveBeenCalled();
      expect(handleFundsCaptured).toHaveBeenCalledWith(
        event.data.object,
        expect.any(PaymentService),
        expect.any(ObjectStorageService),
        getTestDependencies().stripe,
        getTestDependencies().stripeAdapter,
      );
    });

    test('When the event setup_intent.succeeded is triggered for an individual user, then the subscription payment method is updated', async () => {
      const updatePaymentMethod = jest
        .spyOn(PaymentService.prototype, 'updateSubscriptionPaymentMethod')
        .mockResolvedValue(undefined as any);
      const event = {
        id: 'evt_setup_intent',
        type: 'setup_intent.succeeded',
        data: {
          object: {
            id: 'seti_1',
            object: 'setup_intent',
            customer: 'cus_setup',
            payment_method: 'pm_setup',
            metadata: { userType: 'individual' },
          },
        },
      };
      const payloadToString = JSON.stringify(event);

      const header = Stripe.webhooks.generateTestHeaderString({
        payload: payloadToString,
        secret,
      });

      const response = await app.inject({
        method: 'POST',
        path: 'webhook',
        body: Buffer.from(payloadToString),
        headers: {
          'stripe-signature': header,
          'content-type': 'application/json',
        },
      });

      expect(response.statusCode).toBe(204);
      expect(updatePaymentMethod).toHaveBeenCalledWith('cus_setup', 'pm_setup', 'individual');
    });

    test('When the event invoice.payment_failed is triggered, then the invoice is handled as returned by the current Stripe version', async () => {
      const mockedInvoice = getInvoice();
      const currentInvoice = getInvoice({ id: mockedInvoice.id });
      const retrieveInvoice = jest
        .spyOn(getTestDependencies().stripe.invoices, 'retrieve')
        .mockResolvedValue(currentInvoice as any);
      const event = {
        id: 'evt_2',
        type: 'invoice.payment_failed',
        data: { object: mockedInvoice },
      };
      const payloadToString = JSON.stringify(event);

      const header = Stripe.webhooks.generateTestHeaderString({
        payload: payloadToString,
        secret,
      });

      const response = await app.inject({
        method: 'POST',
        path: 'webhook',
        body: Buffer.from(payloadToString),
        headers: {
          'stripe-signature': header,
          'content-type': 'application/json',
        },
      });

      expect(response.statusCode).toBe(204);
      expect(handleInvoicePaymentFailed).toHaveBeenCalled();
      expect(retrieveInvoice).toHaveBeenCalledWith(mockedInvoice.id, { expand: ['discounts'] });
      expect(handleInvoicePaymentFailed).toHaveBeenCalledWith(
        currentInvoice,
        expect.any(ObjectStorageService),
        expect.any(PaymentService),
        expect.any(UsersService),
        getTestDependencies().stripeAdapter,
      );
    });

    test('When the event payment_intent.succeeded is triggered, then the correct function is called', async () => {
      const mockedPaymentIntent = getPaymentIntent();
      const mockedPaymentMethods = getPaymentMethod({
        id: mockedPaymentIntent.payment_method as string,
      });
      const mockedPaymentMethodToDomain = PaymentMethod.toDomain(mockedPaymentMethods);

      const event = {
        id: 'evt_3',
        type: 'payment_intent.succeeded',
        data: { object: mockedPaymentIntent },
      };
      const payloadToString = JSON.stringify(event);

      const getPaymentMethodSpy = jest
        .spyOn(StripeAdapter.prototype, 'retrievePaymentMethod')
        .mockResolvedValue(mockedPaymentMethodToDomain);
      const updateCustomerSpy = jest.spyOn(StripeAdapter.prototype, 'updateCustomer').mockResolvedValue({} as any);

      const header = Stripe.webhooks.generateTestHeaderString({
        payload: payloadToString,
        secret,
      });

      const response = await app.inject({
        method: 'POST',
        path: 'webhook',
        body: Buffer.from(payloadToString),
        headers: {
          'stripe-signature': header,
          'content-type': 'application/json',
        },
      });

      expect(response.statusCode).toBe(204);
      expect(getPaymentMethodSpy).toHaveBeenCalledWith(mockedPaymentIntent.payment_method as string);
      expect(updateCustomerSpy).toHaveBeenCalledWith(mockedPaymentIntent.customer as string, {
        address: mockedPaymentMethodToDomain.address,
      });
    });

    describe('Invoice Payment completed', () => {
      test('When the event invoice.paid is triggered, then the invoice is handled as returned by the current Stripe version', async () => {
        const mockedInvoice = getInvoice({
          status: 'paid',
        });
        const currentInvoice = getInvoice({ id: mockedInvoice.id, customer: mockedInvoice.customer, status: 'paid' });
        jest.spyOn(getTestDependencies().stripe.invoices, 'retrieve').mockResolvedValue(currentInvoice as any);
        const mockedCustomer = getCustomer();
        const event = {
          id: 'evt_2',
          type: 'invoice.paid',
          data: { object: mockedInvoice },
        };
        const payloadToString = JSON.stringify(event);
        const header = Stripe.webhooks.generateTestHeaderString({
          payload: payloadToString,
          secret,
        });
        const getCustomerSpy = jest
          .spyOn(StripeAdapter.prototype, 'getCustomer')
          .mockResolvedValueOnce(Customer.toDomain(mockedCustomer));
        const invoiceCompletedHandlerRunSpy = jest
          .spyOn(InvoiceCompletedHandler.prototype, 'run')
          .mockResolvedValueOnce({ status: 'skipped', reason: 'Business plans are no longer supported' });

        const response = await app.inject({
          method: 'POST',
          path: 'webhook',
          body: Buffer.from(payloadToString),
          headers: {
            'stripe-signature': header,
            'content-type': 'application/json',
          },
        });

        expect(response.statusCode).toBe(200);
        expect(response.json()).toStrictEqual({ status: 'skipped', reason: 'Business plans are no longer supported' });
        expect(getCustomerSpy).toHaveBeenCalledWith(mockedInvoice.customer);
        expect(invoiceCompletedHandlerRunSpy).toHaveBeenCalledWith({
          invoice: currentInvoice,
          customer: Customer.toDomain(mockedCustomer),
          status: 'paid',
        });
      });

      test('When several invoice.paid events are received, then they are all handled by the same handler', async () => {
        const mockedInvoice = getInvoice({ status: 'paid' });
        jest.spyOn(getTestDependencies().stripe.invoices, 'retrieve').mockResolvedValue(mockedInvoice as any);
        jest.spyOn(StripeAdapter.prototype, 'getCustomer').mockResolvedValue(Customer.toDomain(getCustomer()));
        const invoiceCompletedHandlerRunSpy = jest
          .spyOn(InvoiceCompletedHandler.prototype, 'run')
          .mockResolvedValue({ status: 'processed' });
        invoiceCompletedHandlerRunSpy.mockClear();

        for (const eventId of ['evt_paid_1', 'evt_paid_2']) {
          const payloadToString = JSON.stringify({
            id: eventId,
            type: 'invoice.paid',
            data: { object: mockedInvoice },
          });
          const header = Stripe.webhooks.generateTestHeaderString({ payload: payloadToString, secret });

          const response = await app.inject({
            method: 'POST',
            path: 'webhook',
            body: Buffer.from(payloadToString),
            headers: { 'stripe-signature': header, 'content-type': 'application/json' },
          });

          expect(response.statusCode).toBe(200);
        }

        const [firstHandler, secondHandler] = invoiceCompletedHandlerRunSpy.mock.contexts;
        expect(invoiceCompletedHandlerRunSpy).toHaveBeenCalledTimes(2);
        expect(firstHandler).toBeInstanceOf(InvoiceCompletedHandler);
        expect(secondHandler).toBe(firstHandler);
      });
    });
  });
});
