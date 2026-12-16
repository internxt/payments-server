/**
 * New catalog tiers
 *
 * Creates the Mongo tiers for the new Essential (1 TB), Premium (2 TB) and Ultimate (3 TB)
 * products, one per billing type (subscription and lifetime). Each tier is a copy of the
 * current tier with the same label, changing only the product, the label ("<plan> - new")
 * and the Drive space. Existing tiers are never modified and running it twice creates nothing.
 *
 * Usage (mongosh, e.g. the MongoDB Compass shell):
 *   1. Fill NEW_PRODUCT_IDS with the Stripe product ids of the environment you are connected to.
 *   2. Run it with APPLY = false and check that the 6 tiers are copied from the expected tiers.
 *   3. Run it again with APPLY = true to create them.
 *
 * Undo:
 *   db.getSiblingDB('payments').tiers.deleteMany({ productId: { $in: [<the 3 product ids used>] }, label: / - new$/ })
 */
{
  const NEW_PRODUCT_IDS = { essential: '', premium: '', ultimate: '' };
  // false = only prints what it would do; true = creates the tiers
  const APPLY = false;

  const SPACE_BYTES = { essential: 1099511627776, premium: 2199023255552, ultimate: 3298534883328 };
  const tiers = db.getSiblingDB('payments').getCollection('tiers');

  const missing = Object.keys(NEW_PRODUCT_IDS).filter((plan) => !/^prod_\w+$/.test(NEW_PRODUCT_IDS[plan]));
  if (missing.length > 0) {
    print(`Fill NEW_PRODUCT_IDS first, missing or invalid: ${missing.join(', ')}. Nothing done.`);
  } else {
    for (const plan of ['essential', 'premium', 'ultimate']) {
      for (const billingType of ['subscription', 'lifetime']) {
        const productId = NEW_PRODUCT_IDS[plan];
        const name = `${plan} ${billingType} (${productId})`;

        if (tiers.findOne({ productId, billingType })) {
          print(`- ${name}: already exists, skipped`);
          continue;
        }

        const sources = tiers.find({ label: plan, billingType }).toArray();
        if (sources.length !== 1) {
          print(`- ${name}: found ${sources.length} "${plan}" ${billingType} tiers to copy from, NOT created`);
          continue;
        }

        const source = sources[0];
        const { _id, ...copy } = source;
        const tier = {
          ...copy,
          label: `${plan} - new`,
          productId,
          featuresPerService: {
            ...source.featuresPerService,
            drive: { ...source.featuresPerService.drive, maxSpaceBytes: SPACE_BYTES[plan] },
          },
        };

        if (APPLY) {
          const { insertedId } = tiers.insertOne(tier);
          print(`- ${name}: created ${insertedId}, copied from ${source._id} (${source.productId})`);
        } else {
          print(`- ${name}: would copy ${source._id} (${source.productId}) with ${SPACE_BYTES[plan]} bytes`);
        }
      }
    }
  }
}
