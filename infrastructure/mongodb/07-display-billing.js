db.createCollection('display_billing');
db.display_billing.insertOne({
  display: true,
  oses: [{ android: '1.0.0', ios: '1.0.0' }],
});
