db.createCollection('products');
db.products.insertMany([
  {
    _id: ObjectId('66b5c40fa095e0fe64238e7e'),
    paymentGatewayId: 'prod_QSIkFOC1iCrHAd',
    userType: 'business',
  },
  {
    _id: ObjectId('66b5c45fa095e0fe64238e80'),
    paymentGatewayId: 'prod_QSIpZDVYVLVil1',
    userType: 'business',
  },
  {
    _id: ObjectId('6a4bcdad5ca87293837340f5'),
    paymentGatewayId: 'prod_QREVhbb2CiqG6i',
    userType: 'object-storage',
  },
]);
