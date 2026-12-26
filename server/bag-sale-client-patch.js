'use strict';

// Keep the inventory sell selector consistent with the server: any bag item
// whose template has no Gold sale value can still be sold for 1 Gold.
const SELL_GOLD_CALCULATION = 'return Math.floor(t.templateInfo.SellGold+.7*e)}static isAddToChecker';
const MINIMUM_SELL_GOLD_CALCULATION = 'return t.templateInfo.SellGold>0?Math.max(1,Math.floor(t.templateInfo.SellGold+.7*e)):1}static isAddToChecker';

function patchBagSaleClientBundle(source) {
  const contents = String(source);
  const occurrences = contents.split(SELL_GOLD_CALCULATION).length - 1;
  const patchedOccurrences = contents.split(MINIMUM_SELL_GOLD_CALCULATION).length - 1;
  if (occurrences === 0 && patchedOccurrences === 1) return contents;
  if (occurrences !== 1) {
    throw new Error(`Expected one inventory sell Gold calculation, found ${occurrences}`);
  }
  return contents.replace(SELL_GOLD_CALCULATION, MINIMUM_SELL_GOLD_CALCULATION);
}

module.exports = { patchBagSaleClientBundle };
