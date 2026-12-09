import Stripe from 'stripe';
import { NotFoundError } from '../errors/Errors';

export function getPromotionCodeCouponId(promotionCode: Stripe.PromotionCode): Stripe.Coupon['id'] {
  const coupon = promotionCode.promotion.coupon;

  if (!coupon) {
    throw new NotFoundError(`Promotion code ${promotionCode.code} has no coupon`);
  }

  return typeof coupon === 'string' ? coupon : coupon.id;
}

export function getPromotionCodeCoupon(promotionCode: Stripe.PromotionCode): Stripe.Coupon {
  const coupon = promotionCode.promotion.coupon;

  if (!coupon || typeof coupon === 'string') {
    throw new NotFoundError(`The coupon of the promotion code ${promotionCode.code} is not available`);
  }

  return coupon;
}

export function getDiscountCouponId(
  discount?: Stripe.Discount | Stripe.DeletedDiscount | string,
): Stripe.Coupon['id'] | undefined {
  const coupon = typeof discount === 'string' ? undefined : discount?.source?.coupon;

  return typeof coupon === 'string' ? coupon : coupon?.id;
}

export function getCouponAmountOff(coupon: Stripe.Coupon, currency: string): Stripe.Coupon['amount_off'] | undefined {
  if (coupon.amount_off === null) return null;

  const normalizedCurrency = currency.toLowerCase();
  if (coupon.currency === normalizedCurrency) return coupon.amount_off;

  return coupon.currency_options?.[normalizedCurrency]?.amount_off;
}

export function getPercentDiscount(amount: number, percentOff: number): number {
  const percentOffInHundredths = Math.round(percentOff * 100);

  return Math.round((amount * percentOffInHundredths) / 10000);
}
