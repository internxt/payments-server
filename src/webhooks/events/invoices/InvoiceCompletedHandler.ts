import Stripe from 'stripe';
import { SUBSCRIPTION_EARLY_CANCELLATION_KEY } from '../../../constants';
import { ApplyUserTier } from '../../../core/users/ApplyUserTier';
import { PlanToApply } from '../../../core/users/ResolvePlanToApply';
import { Tier } from '../../../core/users/Tier';
import { User, UserType } from '../../../core/users/User';
import { NotFoundError } from '../../../errors/Errors';
import {
  NotFoundSubscriptionError,
  RevokedPurchaseError,
  UnlinkedCustomerError,
  UserNotFoundError,
} from '../../../errors/PaymentErrors';
import { CouponNotBeingTrackedError } from '../../../errors/UsersErrors';
import { StripeAdapter } from '../../../infrastructure/adapters/stripe.adapter';
import { Customer } from '../../../infrastructure/domain/entities/customer';
import Logger from '../../../Logger';
import { PaymentService } from '../../../services/payment.service';
import { TierNotFoundError, TiersService } from '../../../services/tiers.service';
import { UsersService } from '../../../services/users.service';
import { PriceMetadata } from '../../../types/stripe';
import { ObjectStorageWebhookHandler } from '../ObjectStorageWebhookHandler';
import { AxiosError } from 'axios';
import { PreCreatedUserService } from '../../../services/preCreatedUser.service';
import { PreCreatedUserNotFoundError } from '../../../errors/PreCreatedUsersErrors';
import { PreCreatedUser } from '../../../core/users/PreCreatedUser';
import { getDiscountCouponId } from '../../../utils/coupon';
import { InvoiceCompletedResult, Purchase } from './types';

interface InvoiceCompletedHandlerAttributes {
  applyUserTier: ApplyUserTier;
  objectStorageWebhookHandler: ObjectStorageWebhookHandler;
  paymentService: PaymentService;
  tiersService: TiersService;
  usersService: UsersService;
  preCreatedUserService: PreCreatedUserService;
  stripeAdapter: StripeAdapter;
}

export interface InvoiceCompletedHandlerPayload {
  customer: Customer;
  invoice: Stripe.Invoice;
  status: string;
}

export class InvoiceCompletedHandler {
  private readonly applyUserTier: ApplyUserTier;
  private readonly objectStorageWebhookHandler: ObjectStorageWebhookHandler;
  private readonly paymentService: PaymentService;
  private readonly tiersService: TiersService;
  private readonly usersService: UsersService;
  private readonly preCreatedUserService: PreCreatedUserService;
  private readonly stripeAdapter: StripeAdapter;

  constructor({
    applyUserTier,
    objectStorageWebhookHandler,
    paymentService,
    tiersService,
    usersService,
    preCreatedUserService,
    stripeAdapter,
  }: InvoiceCompletedHandlerAttributes) {
    this.applyUserTier = applyUserTier;
    this.objectStorageWebhookHandler = objectStorageWebhookHandler;
    this.paymentService = paymentService;
    this.tiersService = tiersService;
    this.usersService = usersService;
    this.preCreatedUserService = preCreatedUserService;
    this.stripeAdapter = stripeAdapter;
  }

  async run({ customer, invoice, status }: InvoiceCompletedHandlerPayload): Promise<InvoiceCompletedResult> {
    Logger.info(`Processing invoice ${invoice.id} for customer ${customer.id}...`);

    const purchase = await this.identifyPurchase(invoice, status);
    const isLifetimePurchase = purchase.type === 'lifetime';

    switch (purchase.type) {
      case 'not-paid':
        Logger.info(`Invoice ${invoice.id} not paid, skipping processing`);
        return { status: 'skipped', reason: 'Invoice is not paid' };
      case 'early-cancellation':
        Logger.info(`Invoice ${invoice.id} is for early cancellation, cancelling subscription...`);
        return this.cancelEarly(purchase.subscriptionId);
      case 'object-storage':
        Logger.info(`Invoice ${invoice.id} is for object storage, reactivating account if needed...`);
        await this.objectStorageWebhookHandler.reactivateObjectStorageAccount(customer, invoice);
        return { status: 'processed' };
      case 'business':
        Logger.info(`Invoice ${invoice.id} is for a business plan, which is no longer supported. Skipping it`);
        return { status: 'skipped', reason: 'Business plans are no longer supported' };
      default:
        break;
    }

    const { uuid: userUuid, preCreatedUser } = await this.getUserUuid(customer.id, customer.email);
    await this.upsertPaymentsUser(customer.id, userUuid);
    const user = await this.usersService.findUserByUuid(userUuid);

    if (!isLifetimePurchase) {
      await this.assertSubscriptionIsActive(invoice.id, customer.id);
    }

    await this.handleUserCouponRelationship({
      userUuid,
      invoice,
      invoiceLineItem: purchase.lineItem,
      isLifetimePlan: isLifetimePurchase,
    });

    let appliedPlan: PlanToApply;

    try {
      appliedPlan = await this.applyUserTier.apply(
        { ...user, customerId: customer.id, email: customer.email },
        { billingType: purchase.type, invoiceId: invoice.id },
      );
    } catch (error) {
      if (!(error instanceof RevokedPurchaseError)) throw error;

      Logger.info(`Invoice ${invoice.id} was refunded or disputed before being processed. Skipping it`);
      return { status: 'skipped', reason: 'Purchase was refunded or disputed' };
    }

    if (isLifetimePurchase) {
      await this.cancelIndividualSubscription(customer.id);
    }
    const purchasedTier = await this.findTier(purchase.productId, purchase.type);
    const isPurchasedTierApplied = appliedPlan.tier?.id === purchasedTier?.id;

    if (purchasedTier && !isPurchasedTierApplied) {
      Logger.warn(
        `Invoice ${invoice.id} bought tier ${purchasedTier.id} but user ${userUuid} ended with a ${appliedPlan.billingType} plan`,
      );
    }

    if (preCreatedUser) {
      await this.preCreatedUserService.sendSetupEmail(preCreatedUser.uuid, purchasedTier?.label);
    }

    Logger.info(`Invoice ${invoice.id} processed successfully for user ${userUuid}`);

    return { status: 'processed' };
  }

  private async identifyPurchase(invoice: Stripe.Invoice, status: string): Promise<Purchase> {
    if (status !== 'paid') return { type: 'not-paid' };

    const subscriptionIdInInvoiceMeta = invoice.metadata?.subscriptionId;

    if (invoice.metadata?.type === SUBSCRIPTION_EARLY_CANCELLATION_KEY && subscriptionIdInInvoiceMeta) {
      return { type: 'early-cancellation', subscriptionId: subscriptionIdInInvoiceMeta };
    }

    const items = await this.paymentService.getInvoiceLineItems(invoice.id);
    const lineItem = items.data?.[0];
    const priceDetails = lineItem?.pricing?.price_details;

    if (!priceDetails) {
      throw new NotFoundError(`There is no price in the invoice ${invoice.id}. Customer ID: ${invoice.customer}`);
    }

    const product = await this.paymentService.getProduct(priceDetails.product);
    const productId = product.id;
    const productMetadataType = product.metadata?.type;

    if (productMetadataType === UserType.ObjectStorage) return { type: 'object-storage' };
    if (productMetadataType === UserType.Business) return { type: 'business' };

    const { planType } = ((priceDetails.price as Stripe.Price).metadata ?? {}) as Partial<PriceMetadata>;
    const productType = planType?.trim() === 'one_time' ? 'lifetime' : 'subscription';

    return {
      type: productType,
      productId,
      lineItem,
    };
  }

  private async cancelEarly(subscriptionId: string): Promise<InvoiceCompletedResult> {
    const subscription = await this.stripeAdapter.getSubscription(subscriptionId);

    if (subscription.status === 'canceled') {
      Logger.info(`Subscription ${subscriptionId} is already cancelled. Skipping it`);
      return { status: 'skipped', reason: 'Subscription is already cancelled' };
    }

    await this.stripeAdapter.cancelSubscription(subscriptionId);

    return { status: 'processed' };
  }

  private async cancelIndividualSubscription(customerId: Customer['id']): Promise<void> {
    const subscription = await this.paymentService
      .getActiveSubscriptionEntity(customerId, UserType.Individual)
      .catch((error) => {
        if (error instanceof NotFoundSubscriptionError) return null;
        throw error;
      });

    // If the user has sub, we need to cancel it at the moment. We can't use payment service as we use
    // this function for commitment
    if (subscription) {
      await this.stripeAdapter.cancelSubscription(subscription.id);
    }
  }

  private async assertSubscriptionIsActive(invoiceId: Stripe.Invoice['id'], customerId: Customer['id']): Promise<void> {
    await this.paymentService.getActiveSubscriptionEntity(customerId, UserType.Individual).catch((error) => {
      if (!(error instanceof NotFoundSubscriptionError)) throw error;

      throw new NotFoundError(`Invoice ${invoiceId} is paid but customer ${customerId} has no active subscription yet`);
    });
  }

  private async upsertPaymentsUser(customerId: Customer['id'], userUuid: User['uuid']): Promise<void> {
    const userByCustomerId = await this.usersService.findUserByCustomerID(customerId).catch(this.nullIfUserNotFound);

    if (userByCustomerId) {
      await this.usersService.updateUser(customerId, { uuid: userUuid });
      return;
    }

    const userByUuid = await this.usersService.findUserByUuid(userUuid).catch(this.nullIfUserNotFound);

    if (userByUuid) throw new UnlinkedCustomerError(customerId, userUuid);

    await this.usersService.insertUser({ customerId, uuid: userUuid, lifetime: false });
  }

  private nullIfUserNotFound(error: unknown): null {
    if (error instanceof UserNotFoundError) return null;
    throw error;
  }

  private async findTier(productId: Stripe.Product['id'], purchaseType: 'lifetime' | 'subscription') {
    return this.tiersService.getTierProductsByProductsId(productId, purchaseType).catch((error): Tier | null => {
      if (error instanceof TierNotFoundError) return null;
      throw error;
    });
  }

  /**
   * Tries to find the user by email or customer ID and returns the user's UUID.
   *
   * @param customerId - The Stripe customer ID.
   * @param customerEmail - The customer's email, or null if not available.
   * @returns A promise that resolves to an object containing the user's UUID.
   * @throws NotFoundError if the user is not found by email or customer ID.
   */
  private async getUserUuid(
    customerId: User['customerId'],
    customerEmail: string | null,
  ): Promise<{
    uuid: string;
    preCreatedUser?: PreCreatedUser;
  }> {
    // Try to find the user by email from the Drive Server
    if (customerEmail) {
      try {
        const userResponse = await this.usersService.findUserByEmail(customerEmail.toLowerCase());
        if (userResponse?.data) {
          return { uuid: userResponse.data.uuid };
        }
      } catch (error) {
        const err = error as AxiosError;
        const isNotFoundStatusCode = err.response?.status === 404;

        if (isNotFoundStatusCode) {
          const preCreatedUser = await this.preCreatedUserService.get(customerEmail).catch((error) => {
            if (error instanceof PreCreatedUserNotFoundError) {
              return null;
            }

            throw error;
          });

          if (preCreatedUser) {
            return { uuid: preCreatedUser.uuid, preCreatedUser };
          }
        }
        Logger.warn(`Failed to find user by email ${customerEmail} and customer ID ${customerId}. Error: ${error}`);
      }
    }

    // Try to find the user from the Local DB
    try {
      const userByCustomerId = await this.usersService.findUserByCustomerID(customerId);
      if (userByCustomerId) {
        return { uuid: userByCustomerId.uuid };
      }
    } catch (error) {
      Logger.warn(`Failed to find user by email ${customerEmail} and customer ID ${customerId}. Error: ${error}`);
    }

    throw new NotFoundError(`User with email ${customerEmail} and customer ID ${customerId} not found`);
  }

  /**
   * Handle the relationship between the user and the coupon.
   * If the invoice has a discount that we track internally and the coupon is not the free trial one,
   * store the coupon id in the user's `usedCoupons` field.
   * @param userUuid The uuid of the user
   * @param invoice The invoice where the discount is applied
   * @param invoiceLineItem The invoice line item which has the discount
   * @param isLifetimePlan Whether the invoice is for a lifetime plan
   */
  private async handleUserCouponRelationship({
    userUuid,
    invoice,
    invoiceLineItem,
    isLifetimePlan,
  }: {
    userUuid: string;
    invoice: Stripe.Invoice;
    invoiceLineItem: Stripe.InvoiceLineItem;
    isLifetimePlan: boolean;
  }): Promise<void> {
    try {
      const userData = await this.usersService.findUserByUuid(userUuid);
      const userCoupons = await this.usersService.getStoredCouponsByUserId(userData.id);

      const discount = isLifetimePlan ? invoiceLineItem.discounts[0] : invoice.discounts?.[0];
      const couponId = getDiscountCouponId(discount);

      if (!couponId) return;

      const userAlreadyRedeemedCoupon = userCoupons?.includes(couponId);

      if (userAlreadyRedeemedCoupon) return;

      await this.usersService.storeCouponUsedByUser(userData, couponId);
    } catch (err) {
      const error = err as Error;
      if (!(err instanceof CouponNotBeingTrackedError)) {
        Logger.error(`Error while adding user ${userUuid} and coupon: ${error.message}`);
        throw error;
      }
    }
  }
}
