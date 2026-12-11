import { PlanSubscription } from '../../types/subscription';

export interface UserDetails {
  cancellationTrial?: {
    redeemed: boolean;
    redeemedAt: Date;
  };
}

export interface User {
  id: string;
  customerId: string;
  uuid: string;
  lifetime?: boolean;
  details?: UserDetails;
}

export enum UserType {
  Individual = 'individual',
  Business = 'business',
  ObjectStorage = 'object-storage',
}

export type UserSubscription =
  | { type: 'free' }
  | { type: 'lifetime'; productId?: string; tierId?: string | null }
  | {
      type: 'subscription';
      subscriptionId: string;
      amount: number;
      currency: string;
      amountAfterCoupon?: number;
      interval: 'year' | 'month';
      intervalCount: number;
      nextPayment: number;
      priceId: string;
      productId?: string;
      tierId?: string | null;
      userType?: UserType;
      plan: PlanSubscription;
    };
