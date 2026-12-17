// Extra features enabled for the essential fake user (userId is the user _id string).
db.createCollection('user_feature_overrides');
db.user_feature_overrides.insertOne({
  userId: '6900000000000000000000a2',
  featuresPerService: {
    cleaner: { enabled: true },
    cli: { enabled: true },
  },
});
