// Coupons that exist in the Stripe test account (code = Stripe coupon id), and some uses by the fake users.
db.createCollection('coupons');
db.coupons.insertMany([
  { _id: ObjectId('6900000000000000000000c1'), provider: 'stripe', code: 'TSI57jjL' },
  { _id: ObjectId('6900000000000000000000c2'), provider: 'stripe', code: 'a2Ii4Nf2' },
  { _id: ObjectId('6900000000000000000000c3'), provider: 'stripe', code: 'ZbUv0onC' },
  { _id: ObjectId('6900000000000000000000c4'), provider: 'stripe', code: 'Ua2Rdnpo' },
  { _id: ObjectId('6900000000000000000000c5'), provider: 'stripe', code: 'ooAtQuPP' },
  { _id: ObjectId('6900000000000000000000c6'), provider: 'stripe', code: 'YKeeMNee' },
  { _id: ObjectId('6900000000000000000000c7'), provider: 'stripe', code: 'gmCJgUQ5' },
  { _id: ObjectId('6900000000000000000000c8'), provider: 'stripe', code: 'VnJoE7N8' },
  { _id: ObjectId('6900000000000000000000c9'), provider: 'stripe', code: 'c03tEWKf' },
  { _id: ObjectId('6900000000000000000000ca'), provider: 'stripe', code: 'gi3f6INl' },
]);

db.createCollection('users_coupons');
db.users_coupons.insertMany([
  { user: ObjectId('6900000000000000000000a2'), coupon: ObjectId('6900000000000000000000c3') },
  { user: ObjectId('6900000000000000000000a3'), coupon: ObjectId('6900000000000000000000c2') },
  { user: ObjectId('6900000000000000000000a4'), coupon: ObjectId('6900000000000000000000c1') },
]);
