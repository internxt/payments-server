// License codes for the lifetime prices of the "- new" products in the Stripe test account.
const ESSENTIAL_LIFETIME_PRICE = 'price_1UicJGFAOdcgaBMQm5Gl2Cvo';
const PREMIUM_LIFETIME_PRICE = 'price_1UicJdFAOdcgaBMQWPFCR8gA';
const ULTIMATE_LIFETIME_PRICE = 'price_1UicK0FAOdcgaBMQHbgJXxLd';

db.createCollection('license_codes');
db.license_codes.insertMany([
  { code: 'SEED-ESSENTIAL-0001', provider: 'OWN', price_id: ESSENTIAL_LIFETIME_PRICE, redeemed: false },
  { code: 'SEED-ESSENTIAL-0002', provider: 'OWN', price_id: ESSENTIAL_LIFETIME_PRICE, redeemed: false },
  { code: 'SEED-ESSENTIAL-0003', provider: 'OWN', price_id: ESSENTIAL_LIFETIME_PRICE, redeemed: true },
  { code: 'SEED-PREMIUM-0001', provider: 'OWN', price_id: PREMIUM_LIFETIME_PRICE, redeemed: false },
  { code: 'SEED-PREMIUM-0002', provider: 'OWN', price_id: PREMIUM_LIFETIME_PRICE, redeemed: false },
  { code: 'SEED-PREMIUM-0003', provider: 'OWN', price_id: PREMIUM_LIFETIME_PRICE, redeemed: true },
  { code: 'SEED-ULTIMATE-0001', provider: 'OWN', price_id: ULTIMATE_LIFETIME_PRICE, redeemed: false },
  { code: 'SEED-ULTIMATE-0002', provider: 'OWN', price_id: ULTIMATE_LIFETIME_PRICE, redeemed: false },
  { code: 'SEED-ULTIMATE-0003', provider: 'OWN', price_id: ULTIMATE_LIFETIME_PRICE, redeemed: true },
  { code: 'SEED-PREMIUM-0004', provider: 'OWN', price_id: PREMIUM_LIFETIME_PRICE, redeemed: false },
]);
