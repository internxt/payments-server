import Stripe from 'stripe';

export type Purchase =
  | { type: 'not-paid' }
  | { type: 'early-cancellation'; subscriptionId: string }
  | { type: 'object-storage' }
  | { type: 'business' }
  | {
      type: 'lifetime' | 'subscription';
      productId: Stripe.Product['id'];
      lineItem: Stripe.InvoiceLineItem;
    };

export type InvoiceCompletedResult = { status: 'processed' } | { status: 'skipped'; reason: string };
