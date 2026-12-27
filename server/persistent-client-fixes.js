'use strict';

const { patchBagSaleClientBundle } = require('./bag-sale-client-patch');
const {
  patchBattleProtectionClientBundle,
  patchBattleProtectionClientBundle42,
} = require('./battle-protection-client-patch');
const { patchArcaneFeastRecipePreview } = require('./arcane-feast-client-patch');
const { patchOriginRelicVisibility } = require('./origin-relic-client-patch');
const { patchQuestExpiryClientBundle } = require('./quest-expiry-client-patch');

// Reapply user-facing fixes to the upstream bundle on every request. Keep the
// chain centralized so a newly supported release cannot omit these behaviors.
function applyPersistentClientFixes(source, protocol) {
  const withBagSaleRule = patchBagSaleClientBundle(String(source));
  const withQuestExpiry = patchQuestExpiryClientBundle(withBagSaleRule);
  if (protocol === '4.2') {
    const withOriginRelicVisibility = patchOriginRelicVisibility(withQuestExpiry);
    return patchArcaneFeastRecipePreview(patchBattleProtectionClientBundle42(withOriginRelicVisibility));
  }
  if (protocol === 'legacy') return patchBattleProtectionClientBundle(withQuestExpiry);
  throw new Error(`Unsupported client protocol for persistent fixes: ${protocol}`);
}

module.exports = { applyPersistentClientFixes };
