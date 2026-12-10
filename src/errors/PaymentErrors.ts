import { BadRequestError, ConflictError, ForbiddenError, InternalServerError, NotFoundError } from './Errors';

export class NotFoundSubscriptionError extends NotFoundError {
  constructor(message: string) {
    super(message);
  }
}

export class UnlinkedCustomerError extends ConflictError {
  constructor(customerId: string, userUuid: string) {
    super(`Customer ${customerId} is not the customer linked to user ${userUuid}`);
  }
}

export class RevokedPurchaseError extends BadRequestError {
  constructor(invoiceId: string) {
    super(`Purchase of invoice ${invoiceId} was refunded or disputed`);
  }
}

export class InvalidSeatNumberError extends BadRequestError {
  constructor(message: string) {
    super(message);
  }
}

export class IncompatibleSubscriptionTypesError extends BadRequestError {
  constructor(message: string) {
    super(message);
  }
}

export class CustomerNotFoundError extends NotFoundError {
  constructor(email: string) {
    super(`Customer with email ${email} does not exist`);
  }
}

export class MissingParametersError extends BadRequestError {
  constructor(params: string[]) {
    const missingParams = params.join(', ');
    super(`You must provide the following parameters: ${missingParams}`);
  }
}

export class NotFoundPlanByIdError extends NotFoundError {
  constructor(priceId: string) {
    super(`Plan with an id ${priceId} does not exist`);
  }
}

export class NotFoundPromoCodeByNameError extends NotFoundError {
  constructor(promoCodeId: string) {
    super(`Promotion code with an id ${promoCodeId} does not exist`);
  }
}

export class PromoCodeIsNotValidError extends BadRequestError {
  constructor(message: string) {
    super(message);
  }
}

export class ExistingSubscriptionError extends ConflictError {
  constructor(message: string) {
    super(message);
  }
}

export class CommitmentPlanChangeError extends ConflictError {
  constructor() {
    super('The plan cannot be changed until the annual commitment ends');
  }
}

export class CommitmentLifetimePurchaseError extends ConflictError {
  constructor() {
    super('A lifetime plan cannot be bought until the annual commitment ends');
  }
}

export class PlanChangePaymentDeclinedError extends BadRequestError {
  constructor(message = 'The payment of the new plan was declined') {
    super(message);
  }
}

export class InvalidTaxIdError extends BadRequestError {
  constructor() {
    super('The provided Tax ID is invalid');
  }
}

export class UpdateWorkspaceError extends InternalServerError {
  constructor(message: string) {
    super(message);
  }
}

export class UserNotFoundError extends NotFoundError {
  constructor(message = 'User Not Found') {
    super(message);
  }
}

export class PaymentMethodNotFoundError extends NotFoundError {
  constructor(message = 'Payment Method Not Found') {
    super(message);
  }
}

export class ClientSecretNotFoundError extends NotFoundError {
  constructor(message = 'Client Secret Not Found') {
    super(message);
  }
}

export class SubscriptionNotEligibleForEarlyChargeError extends BadRequestError {
  constructor(message = 'The subscription is not eligible for an early charge as it will end this month') {
    super(message);
  }
}

export class InvalidConfirmationTokenError extends ForbiddenError {
  constructor(message = 'The payment confirmation token is invalid, expired or already used') {
    super(message);
  }
}
