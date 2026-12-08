export interface Address {
  line1?: string | null;
  line2?: string | null;
  city?: string | null;
  state?: string | null;
  country?: string | null;
  postalCode?: string | null;
}

export interface PaidInvoice {
  id: string;
  productId: string;
  planType?: string;
  maxSpaceBytes: number;
  chargeId?: string;
  paymentIntentId?: string;
}

export interface ChargeStatus {
  refunded: boolean;
  disputed: boolean;
}

export interface PriceStorage {
  productId: string;
  maxSpaceBytes: number;
}
