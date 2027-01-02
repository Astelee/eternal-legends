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
const { patchGuardListClientBundle42 } = require('./guard-list-client-patch');
const {
  patchWorldBossClientBundle,
  patchWorldBossClientBundle42,
} = require('./world-boss-client-patch');
const { patchImageBitmapFetchRetryClientBundle } = require('./image-bitmap-fetch-retry-client-patch');
const { patchHttpRequestStallRetryClientBundle } = require('./http-request-stall-retry-client-patch');
const { patchLoginInitDataStallRetryClientBundle } = require('./login-init-data-stall-retry-client-patch');
const { patchApkLoginFormClientBundle } = require('./apk-login-form-client-patch');
const { patchSevenTargetButtonClientBundle } = require('./seven-target-button-client-patch');

// Reapply user-facing fixes to the upstream bundle on every request. Keep the
// chain centralized so a newly supported release cannot omit these behaviors.
// Single mutable binding: each patch result is an 11 MB string, and keeping
// every intermediate in its own const holds them all alive until return
// (same OOM as the bundle chains in server/index.js — see there).
function applyPersistentClientFixes(source, protocol) {
  let bundleText = String(source);
  // Bolinha do Pacote de Nível: os Pacotes Especiais são pagos, não há o que coletar.
  bundleText = bundleText.replace(
    /[$\w]+\.Special==([$\w]+)&&!this\._displayedSpecialRedPoint\)/,
    '!1)',
  );
  bundleText = patchBagSaleClientBundle(bundleText);
  bundleText = patchQuestExpiryClientBundle(bundleText);
  if (protocol === '4.2') {
    bundleText = patchOriginRelicVisibility(bundleText);
    bundleText = patchEnchantLuckStoneClientBundle42(bundleText);
    bundleText = patchCampaignBlitzButtonClientBundle42(bundleText);
    bundleText = patchMopupSetPageClientBundle(bundleText);
    bundleText = patchBagGemSocketClientBundle42(bundleText);
    bundleText = patchTalentDiagClientBundle42(bundleText);
    bundleText = patchTalentRootInitClientBundle42(bundleText);
    bundleText = patchGuardListClientBundle42(bundleText);
    bundleText = patchBattleProtectionClientBundle42(bundleText);
    bundleText = patchWorldBossClientBundle42(bundleText);
    bundleText = patchImageBitmapFetchRetryClientBundle(bundleText);
    bundleText = patchHttpRequestStallRetryClientBundle(bundleText);
    bundleText = patchLoginInitDataStallRetryClientBundle(bundleText);
    bundleText = patchApkLoginFormClientBundle(bundleText);
    bundleText = patchSevenTargetButtonClientBundle(bundleText);
    return patchArcaneFeastRecipePreview(bundleText);
  }
  if (protocol === 'legacy') {
    return patchWorldBossClientBundle(patchBattleProtectionClientBundle(bundleText));
  }
  throw new Error(`Unsupported client protocol for persistent fixes: ${protocol}`);
}

module.exports = { applyPersistentClientFixes };