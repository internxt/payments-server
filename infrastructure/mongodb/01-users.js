// Fake users to test with. Their ids are referenced by users_tiers, users_coupons and user_feature_overrides.
db.createCollection('users');
db.users.createIndex({ uuid: 1 }, { unique: true });
db.users.createIndex({ customer_id: 1 }, { unique: true });

db.users.insertMany([
  {
    _id: ObjectId('6900000000000000000000a1'),
    uuid: '1f0c8a52-6b1e-4c39-9a57-0d6f2b8e1a01',
    customer_id: 'cus_SeedFreeUser01',
  },
  {
    _id: ObjectId('6900000000000000000000a2'),
    uuid: '2a7d4b13-8c2f-4e5a-b6d1-3e9f0c7a2b02',
    customer_id: 'cus_SeedEssential02',
  },
  {
    _id: ObjectId('6900000000000000000000a3'),
    uuid: '3b8e5c24-9d3a-4f6b-87e2-4fa01d8b3c03',
    customer_id: 'cus_SeedPremiumLt03',
    lifetime: true,
  },
  {
    _id: ObjectId('6900000000000000000000a4'),
    uuid: '4c9f6d35-ae4b-4a7c-98f3-5ab12e9c4d04',
    customer_id: 'cus_SeedUltimate04',
    details: {
      cancellationTrial: {
        redeemed: true,
        redeemedAt: ISODate('2026-06-01T10:00:00Z'),
      },
    },
  },
  {
    _id: ObjectId('6900000000000000000000a5'),
    uuid: '5da07e46-bf5c-4b8d-a904-6bc23fad5e05',
    customer_id: 'cus_SeedBusiness05',
  },
]);
