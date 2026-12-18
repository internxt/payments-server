/**
 * File versioning in tiers
 *
 * Adds `featuresPerService.drive.fileVersioning.enabled` to every tier that does not have it yet.
 * It is enabled for the tiers that have file versioning in Drive (premium, ultimate, business-standard
 * and business-pro, with or without the " - new" suffix) and disabled for the rest. Tiers that already
 * have the field are never modified, so running it twice changes nothing.
 *
 * Usage (mongosh, e.g. the MongoDB Compass shell):
 *   1. Run it with APPLY = false and check the value printed for every tier.
 *   2. Run it again with APPLY = true to update them.
 *
 * Undo:
 *   db.getSiblingDB('payments').tiers.updateMany({}, { $unset: { 'featuresPerService.drive.fileVersioning': '' } })
 */
{
  // false = only prints what it would do; true = updates the tiers
  const APPLY = false;

  const TIERS_WITH_FILE_VERSIONING = /^(premium|ultimate|business-standard|business-pro)( - new)?$/;
  const tiers = db.getSiblingDB('payments').getCollection('tiers');

  const pending = tiers.find({ 'featuresPerService.drive.fileVersioning': { $exists: false } }).toArray();
  if (pending.length === 0) {
    print('Every tier already has file versioning. Nothing done.');
  }

  for (const tier of pending) {
    const enabled = TIERS_WITH_FILE_VERSIONING.test(tier.label);
    const name = `${tier.label} ${tier.billingType} (${tier.productId})`;

    if (APPLY) {
      tiers.updateOne({ _id: tier._id }, { $set: { 'featuresPerService.drive.fileVersioning': { enabled } } });
    }
    print(`- ${name}: fileVersioning.enabled = ${enabled}${APPLY ? '' : ' (not applied)'}`);
  }
}
