// Tier of each fake user from 01-users.js (the free user has none). userId and tierId are the _id strings.
db.createCollection('users_tiers');
db.users_tiers.insertMany([
  // essential - new, subscription
  { userId: '6900000000000000000000a2', tierId: '6b224bf341b266d5a5a00aa1' },
  // premium - new, lifetime
  { userId: '6900000000000000000000a3', tierId: '6b224bf341b266d5a5a00aa4' },
  // ultimate - new, subscription
  { userId: '6900000000000000000000a4', tierId: '6b224bf341b266d5a5a00aa5' },
  // business-standard
  { userId: '6900000000000000000000a5', tierId: '6762ec76a04586ae610fd758' },
]);
