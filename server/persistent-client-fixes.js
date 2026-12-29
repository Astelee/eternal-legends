'use strict';

const { patchBagSaleClientBundle } = require('./bag-sale-client-patch');
const {
  patchBattleProtectionClientBundle,
  patchBattleProtectionClientBundle42,
} = require('./battle-protection-client-patch');
const { patchArcaneFeastRecipePreview } = require('./arcane-feast-client-patch');
const { patchOriginRelicVisibility } = require('./origin-relic-client-patch');
const { patchQuestExpiryClientBundle } = require('./quest-expiry-client-patch');
const { patchEnchantLuckStoneClientBundle42 } = require('./enchant-luck-stone-client-patch');
const { patchCampaignBlitzButtonClientBundle42, patchMopupSetPageClientBundle } = require('./campaign-blitz-client-patch');
const { patchBagGemSocketClientBundle42 } = require('./bag-gem-socket-client-patch');
const { patchTalentDiagClientBundle42 } = require('./talent-diag-client-patch');
const { patchTalentRootInitClientBundle42 } = require('./talent-root-init-client-patch');

// Reapply user-facing fixes to the upstream bundle on every request. Keep the
// chain centralized so a newly supported release cannot omit these behaviors.
function applyPersistentClientFixes(source, protocol) {
  const withBagSaleRule = patchBagSaleClientBundle(String(source));
  const withQuestExpiry = patchQuestExpiryClientBundle(withBagSaleRule);
  if (protocol === '4.2') {
    const withOriginRelicVisibility = patchOriginRelicVisibility(withQuestExpiry);
    const withEnchantLuckStone = patchEnchantLuckStoneClientBundle42(withOriginRelicVisibility);
    const withBlitzButton = patchCampaignBlitzButtonClientBundle42(withEnchantLuckStone);
    const withMopupSetPage = patchMopupSetPageClientBundle(withBlitzButton);
    const withBagGemSocket = patchBagGemSocketClientBundle42(withMopupSetPage);
    const withTalentDiag = patchTalentDiagClientBundle42(withBagGemSocket);
    const withTalentRootInit = patchTalentRootInitClientBundle42(withTalentDiag);
    return patchArcaneFeastRecipePreview(patchBattleProtectionClientBundle42(withTalentRootInit));
  }
  if (protocol === 'legacy') return patchBattleProtectionClientBundle(withQuestExpiry);
  throw new Error(`Unsupported client protocol for persistent fixes: ${protocol}`);
}

module.exports = { applyPersistentClientFixes };
